/**
 * The control API's HTTP side: who may ask, what a request is read as, and how
 * an answer is written. What a request does is `routes.ts`.
 *
 * One password, sent with every request as `Authorization: Bearer` or `Basic`.
 * There is no cookie and no sign-in, so a web page in a browser on this
 * machine has nothing to borrow; a request that names an `Origin` is a
 * browser's and is refused before the password is looked at. Cleartext, like
 * the browser client, unless something terminates TLS in front.
 */
import http from 'node:http';
import { pipeline } from 'node:stream';

import { errorMessage } from '../../shared/values';
import { readCapped } from '../../node/body';
import { tuning } from '../app/tuning';
import { basicPassword, passwordMatches } from '../host/web/access';
import type { ApiAnswer, ApiRequest } from './routes';

export interface ApiServerOptions {
  /** The password as the settings state it now; blank refuses everybody. */
  password(): string;
  answer(request: ApiRequest): Promise<ApiAnswer>;
  /** A wrong password, or a request refused before it: said, never with what was sent. */
  refused(why: string, from: string): void;
  /** A request that threw: a bug, said with where. */
  problem(message: string): void;
}

const JSON_TYPE = 'application/json; charset=utf-8';

/** What every answer carries: nothing here is a page, and nothing is kept. */
const HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store'
};

/** The password a request carries, or null. */
export function passwordOf(header: string | undefined): string | null {
  const bearer = /^Bearer\s+(.+)$/i.exec(header ?? '');
  return bearer ? bearer[1]!.trim() : basicPassword(header);
}

function write(
  response: http.ServerResponse,
  answer: ApiAnswer,
  problem: (m: string) => void
): void {
  switch (answer.kind) {
    case 'json':
      response.writeHead(answer.status, { ...HEADERS, 'Content-Type': JSON_TYPE });
      response.end(`${JSON.stringify(answer.value, null, 2)}\n`);
      return;
    case 'text':
      response.writeHead(answer.status, { ...HEADERS, 'Content-Type': answer.type });
      response.end(answer.text);
      return;
    case 'stream':
      response.writeHead(200, {
        ...HEADERS,
        'Content-Type': answer.type,
        ...(answer.bytes === null ? {} : { 'Content-Length': String(answer.bytes) })
      });
      // `pipeline` closes the file when the caller hangs up part way.
      pipeline(answer.stream, response, (error) => {
        if (error && (error as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
          problem(`api: a file was cut short: ${errorMessage(error)}`);
        }
      });
      return;
    default:
      answer satisfies never;
  }
}

export function createApiServer(options: ApiServerOptions): http.Server {
  /** Wrong passwords waiting out their delay. */
  let waiting = 0;

  const refuse = (response: http.ServerResponse, status: number, error: string): void =>
    write(response, { kind: 'json', status, value: { error } }, options.problem);

  const signedIn = async (
    request: http.IncomingMessage,
    response: http.ServerResponse
  ): Promise<boolean> => {
    const from = request.socket.remoteAddress ?? 'an unknown address';
    if (request.headers['origin'] !== undefined) {
      options.refused('a request from a web page', from);
      refuse(response, 403, 'The control API does not answer a web page.');
      return false;
    }
    const { mostWaiting, wrongPasswordDelayMs } = tuning().api;
    // Before the password is looked at: while the wrong ones wait, a guess learns nothing, right or not.
    if (waiting >= mostWaiting) {
      options.refused('a request while too many wrong passwords wait', from);
      refuse(response, 429, 'Too many wrong passwords at once. Try again in a moment.');
      return false;
    }
    const expected = options.password();
    const given = passwordOf(request.headers['authorization']);
    if (given !== null && expected.length > 0 && passwordMatches(given, expected)) return true;
    options.refused(given === null ? 'no password' : 'a wrong password', from);
    waiting += 1;
    try {
      await new Promise((resolve) => setTimeout(resolve, wrongPasswordDelayMs));
    } finally {
      waiting -= 1;
    }
    response.setHeader('WWW-Authenticate', 'Bearer');
    refuse(
      response,
      401,
      "Send the password: -H 'Authorization: Bearer PASSWORD', or -u any:PASSWORD."
    );
    return false;
  };

  const handle = async (
    request: http.IncomingMessage,
    response: http.ServerResponse
  ): Promise<void> => {
    if (!(await signedIn(request, response))) return;
    let url: URL;
    let path: string[];
    try {
      url = new URL(request.url ?? '/', 'http://localhost');
      path = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
      refuse(response, 400, 'That address does not read as one.');
      return;
    }
    const method = request.method ?? 'GET';
    let body: unknown = null;
    if (method !== 'GET') {
      const read = await readCapped(request, tuning().api.maxBodyBytes);
      // Past the cap the request is already destroyed: no answer reaches that caller.
      if (read.kind === 'too-large') return;
      if (read.kind === 'failed') {
        refuse(response, 400, `The body could not be read: ${read.reason}`);
        return;
      }
      if (read.text.trim().length > 0) {
        try {
          body = JSON.parse(read.text) as unknown;
        } catch {
          refuse(response, 400, 'The body is not JSON.');
          return;
        }
      }
    }
    const base = `http://${request.headers['host'] ?? 'localhost'}`;
    write(
      response,
      await options.answer({ method, path, query: url.searchParams, body, base }),
      options.problem
    );
  };

  return http.createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      options.problem(`api: ${request.method} ${request.url} failed: ${errorMessage(error)}`);
      if (response.headersSent) response.destroy();
      else refuse(response, 500, `The client failed on that: ${errorMessage(error)}`);
    });
  });
}
