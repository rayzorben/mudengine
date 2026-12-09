/**
 * The HTTP side of web mode: the sign-in page, the built renderer, and the
 * upgrade to the socket that carries `IpcApi`.
 *
 * **Everything is behind the password except the sign-in itself and
 * `/health`.** The renderer is open-source JavaScript and serving it to a
 * stranger leaks nothing, but the line is drawn where it is easy to see: a
 * request without a session gets the sign-in page and a request with one
 * gets the client. The one exception — `/health`, which answers `ok` and
 * nothing else — exists so a container's health check can ask without a
 * password in its command line.
 *
 * **The socket is gated on the upgrade, before any channel is served**, and
 * on the `Origin` as well as the cookie: a browser sends the cookie on a
 * cross-site WebSocket handshake, so a page somewhere else could otherwise
 * open the client's socket in a signed-in browser. An origin that is not
 * this host is refused; a request with no origin at all (a script, a probe)
 * is judged on its credentials alone.
 *
 * **The renderer's CSP is rewritten on the way out.** `src/renderer/index.html`
 * says `default-src 'self'` with no `connect-src`, and whether `'self'`
 * covers a same-origin `ws://` upgrade differs by CSP level and browser (the
 * todo that produced this said: verify, do not assume). So the served copy
 * states `connect-src` for exactly this host, and `npm run smoke:web` loads
 * it in a real Chromium and proves the socket opens under it.
 *
 * Cleartext, and said so: the password travels as a form field and the
 * session as a cookie, and neither is protected on a plain `http://` hop. The
 * sign-in page says it every time it is drawn over one, and the `Secure`
 * flag goes on the cookie only when the request actually came over TLS.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Duplex, Readable } from 'node:stream';

import { RPC_PATH, UPLOAD_NAME_HEADER, UPLOAD_PATH } from '../../../shared/rpc';
import { t } from '../../app/i18n';
import { isWithin } from '../../app/browse';
import { tuning } from '../../app/tuning';
import { AccessTokens, basicPassword, COOKIE, cookieToken, passwordMatches } from './access';
import { readCapped } from '../../../node/body';
import type { StoredUpload } from './uploads';
import { acceptUpgrade, isWebSocketUpgrade, type WebSocketConnection } from '../../../node/sockets';
import { DRAWN_PATH } from './pictures';
import { HEALTH_OK, HEALTH_PATH } from './port';

export interface WebServerOptions {
  /** `out/renderer`: the built window. */
  rendererDir: string;
  /**
   * Where a file of the window is read from instead, or null for where it was
   * asked: a downloaded build's pictures are the installed program's
   * (`host/selfUpdate.ts`).
   */
  pictureFile?(asked: string): string | null;
  password: string;
  tokens: AccessTokens;
  /** Whether `X-Forwarded-Proto` from a proxy in front is believed. */
  trustProxy: boolean;
  /** A signed-in tab has opened the socket. */
  onSocket(connection: WebSocketConnection, remote: string): void;
  /** The server explaining itself: a refused sign-in, a refused upgrade. */
  log(line: string): void;
  /** A file of an installed extension's card page, served at `/ext/<name>/` (todo 84). */
  extensionFile?(name: string, relative: string): string | null;
  /** The file a tab was handed to download, given once (`downloads.ts`). */
  download?(token: string): string | null;
  /** A picture a tab was sent the address of, by its name there (`pictures.ts`). */
  drawn?(name: string): Buffer | null;
  /** A file sent from the viewer's machine, stored under the home (`uploads.ts`). */
  upload?(name: string, body: Readable, most: number): Promise<StoredUpload>;
}

/** An extension's card page: `/ext/<name>/<path>`. */
const EXTENSION_PATH = /^\/ext\/([^/]+)\/(.*)$/;

/** A file handed to a tab: `/download/<token>/<name>`. */
const DOWNLOAD_PATH = /^\/download\/([0-9a-f]+)\/[^/]+$/;

export interface WebServer {
  listen(port: number, host: string): Promise<{ port: number; host: string }>;
  close(): void;
}

/** What the server will hand out by extension, and nothing else. */
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm'
};

/** The marker the renderer's CSP carries, and what it becomes for one host. */
const CSP_MARKER = "default-src 'self';";

/** A `Host` header worth writing into a policy: a name or address, and a port. */
const HOST_HEADER = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/** The longest sign-in body accepted. A password is not a kilobyte. */
const LOGIN_BODY_LIMIT = 4096;

/** What every response carries, so a browser cannot be talked into guessing. */
const HARDENING: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer'
};

/**
 * An extension's card page is drawn in a frame of the client's own page, so
 * it may be framed by this origin alone (todo 84). The page arrives whole in
 * one file: a sandboxed frame's own requests carry no cookie, so a script or
 * stylesheet beside it would be refused at the password.
 */
const FRAMED_BY_US: Record<string, string> = {
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "frame-ancestors 'self'"
};

/** A file name as RFC 5987 writes one, which also escapes what `encodeURIComponent` leaves. */
function headerValue(name: string): string {
  return encodeURIComponent(name).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The sign-in page.
 *
 * Self-contained on purpose: it is served to somebody who has not signed in,
 * so it links to nothing that is gated, and it carries its own few lines of
 * style rather than the renderer's stylesheet. The words are the dictionary's
 * like every other string the client shows.
 */
export function loginPage(options: { wrong: boolean; cleartext: boolean }): string {
  const lines = [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(t('web.login.title'))}</title>`,
    '<style>',
    'html{color-scheme:dark;background:#1a1d24;color:#d6d9e0;font:15px/1.5 system-ui,sans-serif}',
    'body{margin:0;min-height:100vh;display:grid;place-items:center}',
    'main{background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:28px 32px;width:min(380px,90vw);box-shadow:0 18px 40px rgba(0,0,0,0.35)}',
    'h1{font-size:20px;margin:0 0 6px;font-weight:600}',
    'p{margin:0 0 14px;color:#a8adb8}',
    'label{display:block;margin:0 0 12px}',
    'span{display:block;font-size:13px;margin-bottom:4px;color:#a8adb8}',
    'input{width:100%;box-sizing:border-box;font:inherit;padding:9px 11px;border-radius:8px;border:1px solid rgba(255,255,255,0.14);background:rgba(0,0,0,0.25);color:inherit}',
    'button{font:inherit;padding:9px 16px;border-radius:8px;border:0;background:#4f8fa8;color:#0f1216;cursor:pointer}',
    '.wrong{color:#e9a2a2}',
    '.note{font-size:13px;color:#c9a35a;margin-top:16px}',
    '</style>',
    '</head>',
    '<body>',
    '<main>',
    `<h1>${escapeHtml(t('web.login.heading'))}</h1>`,
    `<p>${escapeHtml(t('web.login.lead'))}</p>`,
    '<form method="post" action="/login">',
    `<label><span>${escapeHtml(t('web.login.passwordLabel'))}</span>`,
    '<input autocomplete="current-password" autofocus name="password" type="password"></label>',
    options.wrong ? `<p class="wrong">${escapeHtml(t('web.login.wrong'))}</p>` : '',
    `<button type="submit">${escapeHtml(t('web.login.submit'))}</button>`,
    '</form>',
    options.cleartext ? `<p class="note">${escapeHtml(t('web.login.cleartext'))}</p>` : '',
    '</main>',
    '</body>',
    '</html>'
  ];
  return lines.filter((line) => line.length > 0).join('\n');
}

/** The renderer's page with `connect-src` stated for the host it was asked from. */
export function withConnectSrc(html: string, host: string): string {
  if (!HOST_HEADER.test(host)) return html;
  return html.replace(
    CSP_MARKER,
    `default-src 'self'; connect-src 'self' ws://${host} wss://${host};`
  );
}

export function createWebServer(options: WebServerOptions): WebServer {
  const rendererDir = path.resolve(options.rendererDir);
  let indexHtml: string | null = null;
  let saidNoMarker = false;

  const index = (): string => {
    indexHtml ??= fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
    if (!indexHtml.includes(CSP_MARKER) && !saidNoMarker) {
      saidNoMarker = true;
      options.log(
        "web: the renderer's index.html carries no CSP marker to state connect-src in, so the socket relies on 'self'."
      );
    }
    return indexHtml;
  };

  /*
   * Whether the browser's hop is TLS. The socket knows; a header only claims.
   * `X-Forwarded-Proto` is believed only when whoever runs the client has
   * said a proxy of theirs is in front (`trustProxy`), because it arrives in
   * the request and a hop that is not TLS to the browser could otherwise
   * suppress the cleartext warning and mark the cookie `Secure`.
   */
  const encrypted = (request: http.IncomingMessage): boolean =>
    Boolean((request.socket as { encrypted?: boolean }).encrypted) ||
    (options.trustProxy &&
      String(request.headers['x-forwarded-proto'] ?? '').toLowerCase() === 'https');

  /**
   * What a request carries: a session, the password as Basic, the *wrong*
   * password as Basic, or nothing. The third is its own answer because it is
   * a guess, and a guess is throttled and said out loud whichever door it
   * came through — the form is not the only one.
   */
  type Credentials = 'session' | 'basic' | 'wrong-basic' | 'none';
  const credentialsOf = (request: http.IncomingMessage): Credentials => {
    if (options.tokens.has(cookieToken(request.headers['cookie']))) return 'session';
    const basic = basicPassword(request.headers['authorization']);
    if (basic === null) return 'none';
    return passwordMatches(basic, options.password) ? 'basic' : 'wrong-basic';
  };

  const remoteOf = (request: http.IncomingMessage): string =>
    `${request.socket.remoteAddress ?? '?'}:${request.socket.remotePort ?? '?'}`;

  /*
   * A wrong password, said out loud and answered slowly. The delay is the
   * whole of the rate limit — a guess a second — and it is imposed on the
   * wrong answer only, so somebody who mistyped once pays it once.
   */
  const refusedSignIn = async (request: http.IncomingMessage, how: string): Promise<void> => {
    options.log(`web: refused a sign-in (${how}) from ${remoteOf(request)}.`);
    await new Promise((resolve) => setTimeout(resolve, tuning().web.loginDelayMs));
  };

  /**
   * The `Origin` a request names when it is not this host, else null. A
   * request with no origin (a script, a probe) is judged on its credentials.
   */
  const foreignOrigin = (request: http.IncomingMessage): string | null => {
    const origin = request.headers['origin'];
    if (typeof origin !== 'string') return null;
    let originHost = '';
    try {
      originHost = new URL(origin).host;
    } catch {
      // An origin that is not a URL is not this host.
    }
    return originHost === String(request.headers['host'] ?? '') ? null : origin;
  };

  const reply = (
    response: http.ServerResponse,
    status: number,
    headers: Record<string, string>,
    body: string | Buffer | null
  ): void => {
    response.writeHead(status, { ...HARDENING, ...headers });
    response.end(body ?? undefined);
  };

  const page = (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    status: number,
    wrong: boolean,
    headers: Record<string, string> = {}
  ): void => {
    reply(
      response,
      status,
      {
        ...headers,
        'Content-Type': CONTENT_TYPES['.html']!,
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'"
      },
      request.method === 'HEAD' ? null : loginPage({ wrong, cleartext: !encrypted(request) })
    );
  };

  /** The sign-in form's body; one past the limit or cut off reads as no password. */
  const readBody = async (request: http.IncomingMessage): Promise<string | null> => {
    const body = await readCapped(request, LOGIN_BODY_LIMIT);
    return body.kind === 'read' ? body.text : null;
  };

  const login = async (
    request: http.IncomingMessage,
    response: http.ServerResponse
  ): Promise<void> => {
    if (request.method !== 'POST') {
      reply(response, 405, { Allow: 'POST', 'Content-Type': CONTENT_TYPES['.txt']! }, 'POST');
      return;
    }
    const body = await readBody(request);
    const given = body === null ? '' : (new URLSearchParams(body).get('password') ?? '');
    if (given.length > 0 && passwordMatches(given, options.password)) {
      const token = options.tokens.issue();
      const cookie = [
        `${COOKIE}=${token}`,
        'HttpOnly',
        'SameSite=Strict',
        'Path=/',
        ...(encrypted(request) ? ['Secure'] : [])
      ].join('; ');
      reply(
        response,
        303,
        { Location: '/', 'Set-Cookie': cookie, 'Cache-Control': 'no-store' },
        null
      );
      return;
    }
    await refusedSignIn(request, 'form');
    page(request, response, 401, true);
  };

  const serveStatic = (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    pathname: string
  ): void => {
    const wanted = pathname === '/' ? '/index.html' : pathname;
    const file = path.resolve(rendererDir, `.${wanted}`);
    if (!isWithin(rendererDir, file)) {
      reply(response, 404, { 'Content-Type': CONTENT_TYPES['.txt']! }, 'not found');
      return;
    }
    const type = CONTENT_TYPES[path.extname(file).toLowerCase()];
    if (type === undefined) {
      reply(response, 404, { 'Content-Type': CONTENT_TYPES['.txt']! }, 'not found');
      return;
    }

    if (wanted === '/index.html') {
      let html: string;
      try {
        html = withConnectSrc(index(), String(request.headers['host'] ?? ''));
      } catch (error) {
        options.log(`web: the renderer is not built: ${String(error)}`);
        reply(
          response,
          500,
          { 'Content-Type': CONTENT_TYPES['.txt']! },
          'the renderer is not built'
        );
        return;
      }
      reply(
        response,
        200,
        { 'Content-Type': type, 'Cache-Control': 'no-store' },
        request.method === 'HEAD' ? null : html
      );
      return;
    }

    // Vite names every asset by its content hash, so a cached one can never
    // be stale; anything else is re-asked for on each load.
    sendFile(
      request,
      response,
      options.pictureFile?.(file) ?? file,
      type,
      wanted.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
    );
  };

  /** A file off the disk, streamed; a 404 where it is not one. */
  const sendFile = (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    file: string,
    type: string,
    cache: string,
    headers: Record<string, string> = {}
  ): void => {
    fs.stat(file, (error, stat) => {
      if (error || !stat.isFile()) {
        reply(response, 404, { 'Content-Type': CONTENT_TYPES['.txt']! }, 'not found');
        return;
      }
      response.writeHead(200, {
        ...HARDENING,
        ...headers,
        'Content-Type': type,
        'Content-Length': String(stat.size),
        'Cache-Control': cache
      });
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      const stream = fs.createReadStream(file);
      stream.on('error', () => response.destroy());
      stream.pipe(response);
    });
  };

  const handle = async (
    request: http.IncomingMessage,
    response: http.ServerResponse
  ): Promise<void> => {
    let pathname: string;
    try {
      pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    } catch {
      reply(response, 400, { 'Content-Type': CONTENT_TYPES['.txt']! }, 'bad request');
      return;
    }

    if (pathname === HEALTH_PATH) {
      reply(
        response,
        200,
        { 'Content-Type': CONTENT_TYPES['.txt']!, 'Cache-Control': 'no-store' },
        HEALTH_OK
      );
      return;
    }
    if (pathname === '/login') {
      await login(request, response);
      return;
    }
    const credentials = credentialsOf(request);
    if (credentials === 'wrong-basic') await refusedSignIn(request, 'Basic');
    if (credentials === 'wrong-basic' || credentials === 'none') {
      page(request, response, 401, false);
      return;
    }
    if (pathname === UPLOAD_PATH) {
      await receiveUpload(request, response);
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      reply(response, 405, { Allow: 'GET, HEAD', 'Content-Type': CONTENT_TYPES['.txt']! }, 'GET');
      return;
    }
    const extension = EXTENSION_PATH.exec(pathname);
    if (extension !== null) {
      serveExtension(request, response, extension[1]!, extension[2]!);
      return;
    }
    const drawn = DRAWN_PATH.exec(pathname);
    if (drawn !== null) {
      serveDrawn(request, response, drawn[1]!);
      return;
    }
    const download = DOWNLOAD_PATH.exec(pathname);
    if (download !== null) {
      serveDownload(request, response, download[1]!);
      return;
    }
    serveStatic(request, response, pathname);
  };

  /** An extension's card page, behind the same password as the client. */
  const serveExtension = (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    name: string,
    relative: string
  ): void => {
    let file: string | null = null;
    try {
      file =
        options.extensionFile?.(decodeURIComponent(name), decodeURIComponent(relative)) ?? null;
    } catch {
      file = null;
    }
    const type = file === null ? undefined : CONTENT_TYPES[path.extname(file).toLowerCase()];
    if (file === null || type === undefined) {
      reply(response, 404, { 'Content-Type': CONTENT_TYPES['.txt']! }, 'not found');
      return;
    }
    // Framed by the client's own card, and by nothing else.
    sendFile(request, response, file, type, 'no-cache', FRAMED_BY_US);
  };

  /**
   * A picture a tab was sent the address of. The name is the hash of its
   * bytes, so the browser keeps it for good: a window started over loads its
   * portraits from the browser's own store.
   */
  const serveDrawn = (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    name: string
  ): void => {
    const bytes = options.drawn?.(name) ?? null;
    const type = CONTENT_TYPES[path.extname(name)];
    if (bytes === null || type === undefined) {
      reply(response, 404, { 'Content-Type': CONTENT_TYPES['.txt']! }, 'not found');
      return;
    }
    reply(
      response,
      200,
      {
        'Content-Type': type,
        'Content-Length': String(bytes.length),
        'Cache-Control': 'private, max-age=31536000, immutable'
      },
      request.method === 'HEAD' ? null : bytes
    );
  };

  /**
   * A file handed to a tab, saved into the browser's downloads. Only a GET
   * takes it, since the link is good for one fetch and a HEAD would spend it.
   */
  const serveDownload = (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    token: string
  ): void => {
    const file = request.method === 'GET' ? (options.download?.(token) ?? null) : null;
    if (file === null) {
      reply(response, 404, { 'Content-Type': CONTENT_TYPES['.txt']! }, 'not found');
      return;
    }
    sendFile(request, response, file, 'application/octet-stream', 'no-store', {
      'Content-Disposition': `attachment; filename*=UTF-8''${headerValue(path.basename(file))}`
    });
  };

  /**
   * A file sent from the viewer's machine (`uploads.ts`). POST only, from
   * this host's own page: the cookie is `SameSite=Strict`, but a browser
   * resends Basic credentials to any site that asks, so the origin is
   * checked here as on the socket. The name rides in a header, which also
   * makes a cross-site form unable to send it without a preflight.
   */
  const receiveUpload = async (
    request: http.IncomingMessage,
    response: http.ServerResponse
  ): Promise<void> => {
    const text = { 'Content-Type': CONTENT_TYPES['.txt']!, 'Cache-Control': 'no-store' };
    if (request.method !== 'POST') {
      reply(response, 405, { ...text, Allow: 'POST' }, 'POST');
      return;
    }
    const foreign = foreignOrigin(request);
    const rawName = request.headers[UPLOAD_NAME_HEADER];
    if (options.upload === undefined || foreign !== null || typeof rawName !== 'string') {
      if (foreign !== null) {
        options.log(`web: refused an upload from ${remoteOf(request)}: origin ${foreign}.`);
      }
      reply(response, 403, text, 'forbidden');
      request.resume();
      return;
    }
    let name: string;
    try {
      name = decodeURIComponent(rawName);
    } catch {
      reply(response, 400, text, 'bad name');
      request.resume();
      return;
    }
    // Refused before a byte is read when the browser said how much is coming.
    // Every file-in point shares the upload, so it takes the largest of their caps.
    const { maxImportBytes, maxLayoutBytes } = tuning().transfer;
    const most = Math.max(maxImportBytes, maxLayoutBytes);
    const declared = Number(request.headers['content-length'] ?? NaN);
    if (Number.isFinite(declared) && declared > most) {
      reply(response, 413, text, 'too large');
      request.resume();
      return;
    }
    const stored = await options.upload(name, request, most);
    switch (stored.kind) {
      case 'stored':
        reply(
          response,
          201,
          { 'Content-Type': CONTENT_TYPES['.json']!, 'Cache-Control': 'no-store' },
          JSON.stringify({ file: stored.file })
        );
        return;
      case 'too-large':
        if (!response.destroyed) reply(response, 413, text, 'too large');
        return;
      case 'bad-name':
        reply(response, 400, text, 'bad name');
        request.resume();
        return;
      case 'failed':
        options.log(`web: an upload from ${remoteOf(request)} failed: ${stored.reason}`);
        if (!response.destroyed) reply(response, 500, text, 'error');
        return;
      default: {
        const never: never = stored;
        return never;
      }
    }
  };

  /** A refused upgrade: one status line, and the socket goes. */
  const refuse = (socket: Duplex, status: string): void => {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };

  const upgrade = async (
    request: http.IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): Promise<void> => {
    let pathname = '';
    try {
      pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    } catch {
      // Refused below, as a path that is not the socket's.
    }
    if (pathname !== RPC_PATH || !isWebSocketUpgrade(request)) {
      refuse(socket, '404 Not Found');
      return;
    }
    const credentials = credentialsOf(request);
    if (credentials === 'wrong-basic' || credentials === 'none') {
      options.log(`web: refused a socket from ${remoteOf(request)}: not signed in.`);
      if (credentials === 'wrong-basic') await refusedSignIn(request, 'Basic');
      refuse(socket, '401 Unauthorized');
      return;
    }
    const foreign = foreignOrigin(request);
    if (foreign !== null) {
      options.log(
        `web: refused a socket from ${remoteOf(request)}: origin ${foreign} is not this host.`
      );
      refuse(socket, '403 Forbidden');
      return;
    }
    const connection = acceptUpgrade(request, socket, head, {
      maxMessageBytes: tuning().web.maxMessageBytes,
      maxBufferedBytes: tuning().web.maxBufferedBytes,
      deflateMinBytes: tuning().web.deflateMinBytes
    });
    options.onSocket(connection, remoteOf(request));
  };

  /*
   * Neither handler may reject into `unhandledRejection`: in web mode there
   * is no window for the guard to report through, and an aborted request
   * body is an ordinary thing a client does.
   */
  const server = http.createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      options.log(`web: ${request.method ?? ''} ${request.url ?? ''} failed: ${String(error)}`);
      if (!response.headersSent) {
        reply(response, 500, { 'Content-Type': CONTENT_TYPES['.txt']! }, 'error');
      } else {
        response.destroy();
      }
    });
  });
  server.on('upgrade', (request, socket, head) => {
    upgrade(request, socket, head).catch((error: unknown) => {
      options.log(`web: upgrade from ${remoteOf(request)} failed: ${String(error)}`);
      socket.destroy();
    });
  });

  return {
    listen: (port, host) =>
      new Promise((resolve, reject) => {
        const failed = (error: NodeJS.ErrnoException): void => {
          server.off('listening', listening);
          reject(
            error.code === 'EADDRINUSE'
              ? new Error(`${host}:${port} is already in use — is another client serving there?`)
              : error
          );
        };
        const listening = (): void => {
          server.off('error', failed);
          const address = server.address();
          const bound = typeof address === 'object' && address !== null ? address.port : port;
          resolve({ port: bound, host });
        };
        server.once('error', failed);
        server.once('listening', listening);
        server.listen(port, host);
      }),
    close: () => {
      server.close();
      // Idle keep-alive connections would otherwise hold the process open
      // past the sockets it has already said goodbye on.
      server.closeAllConnections();
    }
  };
}
