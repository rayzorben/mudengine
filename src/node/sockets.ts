/**
 * A WebSocket, RFC 6455, in the few hundred lines it takes: the server side
 * for the web host's browser tabs and the peer gateway's installs, and the
 * client side for an install dialling the gateway (`connectWebSocket`), since
 * Electron's Node 20 has no WebSocket client.
 *
 * Written rather than depended on, for the reason `yaml` and `mdb-reader` are
 * bundled: the main chunk externalises its dependencies, so a package here is
 * a `node_modules` the container has to carry and a resolution Electron's ESM
 * loader has to get right, for a protocol whose server half is a handshake,
 * a frame header and a masking XOR. Text frames only, since the wire is JSON
 * (`src/shared/rpc.ts`); a peer that sends anything else is closed with the
 * code that says why, never accommodated.
 *
 * What is refused, and with which close code, because each is a peer that is
 * not our bridge: an unmasked client frame (1002, the protocol says a client
 * masks), a reserved bit (1002), a control frame fragmented or over 125
 * bytes (1002), a binary frame (1003), invalid UTF-8 (1007), and a message
 * larger than the cap (1009). The cap is the caller's (`tuning.web.maxMessageBytes`
 * for a tab, `GATEWAY_LIMITS` for an install) and is checked on the
 * *declared* length before a byte of payload is held.
 *
 * `permessage-deflate` (RFC 7692) when the browser offers it, each message
 * on its own (no context takeover either way): the browser inflates in its
 * network layer, off the page's thread, and nothing is kept per socket. A
 * compressed message is inflated under the same cap.
 */
import { createHash, randomBytes } from 'node:crypto';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { constants as zlib, deflateRawSync, inflateRawSync } from 'node:zlib';
import type { Duplex } from 'node:stream';

/** The constant the handshake mixes into the key. It is what the RFC says it is. */
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const OPCODE = {
  continuation: 0x0,
  text: 0x1,
  binary: 0x2,
  close: 0x8,
  ping: 0x9,
  pong: 0xa
} as const;

/** What a deflated message ends with before the sender strips it (RFC 7692 §7.2.1). */
const DEFLATE_TAIL = Buffer.from([0x00, 0x00, 0xff, 0xff]);
/** The bit a compressed message's first frame carries. */
const RSV1 = 0x40;

/**
 * How long a socket this side closed waits for the peer to finish its half
 * before it is destroyed. A peer that has gone never does, and its socket
 * would hold its slot, and a client's reconnect, until the operating system
 * gave up on it.
 */
const CLOSE_GRACE_MS = 5000;

/**
 * The most the socket is handed at once, and the most it holds before it is
 * handed more: `left` moves in steps of this, so a ping sweep sees a slow peer
 * taking a large frame (`host/web/pulse.ts`).
 */
const SLICE_BYTES = 65_536;
/** How many slices passed on are dropped from the queue's front at once. */
const COMPACT_AT = 256;

/** The extension this server agrees to: each message deflated on its own. */
const DEFLATE_RESPONSE =
  'permessage-deflate; server_no_context_takeover; client_no_context_takeover';

/** Whether the browser offered `permessage-deflate`. */
export function offersDeflate(request: IncomingMessage): boolean {
  return String(request.headers['sec-websocket-extensions'] ?? '')
    .split(',')
    .some((offer) => offer.split(';')[0]!.trim().toLowerCase() === 'permessage-deflate');
}

/** `Sec-WebSocket-Accept` for a client's `Sec-WebSocket-Key`. */
export function acceptKey(key: string): string {
  return createHash('sha1').update(`${key}${GUID}`).digest('base64');
}

/** Whether a request is a WebSocket upgrade this server understands. */
export function isWebSocketUpgrade(request: IncomingMessage): boolean {
  const upgrade = String(request.headers['upgrade'] ?? '').toLowerCase();
  const connection = String(request.headers['connection'] ?? '').toLowerCase();
  const key = request.headers['sec-websocket-key'];
  const version = request.headers['sec-websocket-version'];
  return (
    upgrade === 'websocket' &&
    connection.split(',').some((token) => token.trim() === 'upgrade') &&
    typeof key === 'string' &&
    key.length > 0 &&
    version === '13'
  );
}

/**
 * One frame. A server's is never masked and a client's always is, which is
 * what the RFC says of each; `mask` is the client's four random bytes.
 * Exported for the tests, which are the other side of the wire.
 */
export function frame(
  opcode: number,
  payload: Buffer,
  compressed = false,
  mask: Buffer | null = null
): Buffer {
  const length = payload.length;
  const first = 0x80 | (compressed ? RSV1 : 0) | opcode;
  const maskBit = mask === null ? 0 : 0x80;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([first, maskBit | length]);
  } else if (length < 0x10000) {
    header = Buffer.alloc(4);
    header[0] = first;
    header[1] = maskBit | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = first;
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  if (mask === null) return Buffer.concat([header, payload]);
  const masked = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) masked[i] = payload[i]! ^ mask[i & 3]!;
  return Buffer.concat([header, mask, masked]);
}

/** Which end of the socket this is: a client masks what it sends, a server never does. */
export type SocketSide = 'server' | 'client';

export interface ConnectionOptions {
  /** The largest message accepted, declared length included. */
  maxMessageBytes: number;
  /**
   * How much may be queued for a peer that is not reading before it is
   * closed. The game stream arrives at stream rate whether or not a tab
   * takes it, and a tab that has stalled would otherwise hold it all in
   * main's heap until the ping sweep noticed.
   */
  maxBufferedBytes: number;
  /** Messages shorter than this go uncompressed: a beat or an ack gains nothing. */
  deflateMinBytes: number;
}

/**
 * A live socket after the handshake.
 *
 * Callbacks rather than an emitter: there are three things a peer can do and
 * one thing it can stop doing, and a field per event is the whole of the
 * interface. `onClose` fires exactly once, however the socket ended.
 */
export class WebSocketConnection {
  onMessage: ((text: string) => void) | null = null;
  onClose: ((code: number, reason: string) => void) | null = null;
  onPong: (() => void) | null = null;

  private buffer: Buffer = Buffer.alloc(0);
  /** A message being reassembled from fragments, or null between messages. */
  private fragments: Buffer[] | null = null;
  private fragmentBytes = 0;
  /** The message being reassembled was sent compressed. */
  private fragmentsDeflated = false;
  private closeSent = false;
  private closed = false;
  /** What this side said on the way out, so the end is reported as it was meant. */
  private saidGoodbye: { code: number; reason: string } | null = null;
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });
  /**
   * Bytes of a reply the tab asked for not yet passed on, each slice taken
   * off in its own write's callback; the cap counts what is beyond them.
   */
  private requested = 0;
  /** Bytes written here, a ping's and a close's included. */
  private handed = 0;
  /** Slices not yet handed to the socket, from `waitingAt` on (`pump`). */
  private waiting: Array<{ bytes: Buffer; requested: boolean }> = [];
  private waitingAt = 0;
  private waitingBytes = 0;
  private endSent = false;
  /** The stream is corked until this turn's code has returned (`gather`). */
  private gathering = false;

  constructor(
    private readonly socket: Duplex,
    private readonly options: ConnectionOptions,
    /** `permessage-deflate` was agreed in the handshake. */
    private readonly deflate = false,
    private readonly side: SocketSide = 'server'
  ) {
    socket.on('data', (chunk: Buffer) => this.feed(chunk));
    socket.on('error', () => this.socket.destroy());
    socket.on('close', () =>
      this.ended(this.saidGoodbye?.code ?? 1006, this.saidGoodbye?.reason ?? '')
    );
  }

  get open(): boolean {
    return !this.closed && !this.closeSent;
  }

  /** Bytes written so far: where in the stream the next frame starts. */
  get sent(): number {
    return this.handed;
  }

  /**
   * Of `sent`, the bytes that have left this process for the peer. A frame
   * written behind a backlog cannot have reached the peer while `left` is
   * short of where it ended, however long ago it was written.
   */
  get left(): number {
    return this.handed - this.buffered;
  }

  /** Bytes written here that the socket has not passed on yet. */
  private get buffered(): number {
    return this.waitingBytes + this.socket.writableLength;
  }

  /**
   * Queues a frame in slices and hands the socket what it has room for. The
   * socket counts a write as gone only when all of it is, so a frame of
   * megabytes handed over whole would read as nothing leaving for as long as
   * a slow peer takes it, which is what a peer that has gone looks like.
   */
  private write(bytes: Buffer, requested = false): void {
    this.handed += bytes.length;
    this.waitingBytes += bytes.length;
    if (requested) this.requested += bytes.length;
    for (let at = 0; at === 0 || at < bytes.length; at += SLICE_BYTES) {
      this.waiting.push({
        bytes: bytes.length <= SLICE_BYTES ? bytes : bytes.subarray(at, at + SLICE_BYTES),
        requested
      });
    }
    this.pump();
  }

  private readonly pump = (): void => {
    // Nothing more can leave: what waits is dropped, not written into a dead socket.
    if (this.closed || this.socket.destroyed) {
      this.waiting = [];
      this.waitingAt = 0;
      this.waitingBytes = 0;
      return;
    }
    if (this.waitingAt < this.waiting.length) this.gather();
    while (this.waitingAt < this.waiting.length && this.socket.writableLength < SLICE_BYTES) {
      const next = this.waiting[this.waitingAt]!;
      this.waitingAt += 1;
      this.waitingBytes -= next.bytes.length;
      this.socket.write(next.bytes, () => {
        // Slice by slice, as `buffered` falls, so the cap counts neither twice.
        if (next.requested) this.requested -= next.bytes.length;
        this.pump();
      });
    }
    if (this.waitingAt < this.waiting.length) {
      // A backlog that never empties would otherwise keep every slice it has passed on.
      if (this.waitingAt >= COMPACT_AT) {
        this.waiting = this.waiting.slice(this.waitingAt);
        this.waitingAt = 0;
      }
      return;
    }
    this.waiting = [];
    this.waitingAt = 0;
    // The close frame was the last thing queued: the stream ends behind it.
    if (this.closeSent && !this.endSent) {
      this.endSent = true;
      this.socket.end();
    }
  };

  /**
   * Holds what is written in this turn of the loop in the stream, and passes
   * it on as one write once the code running has returned. A read of the game
   * socket queues a frame for each line and each change of the character, and
   * a write for each held main ahead of the command that read decided (OCI,
   * 2026-12-12: the socket's own write was 12% of main's time reading).
   */
  private gather(): void {
    if (this.gathering) return;
    this.gathering = true;
    this.socket.cork();
    process.nextTick(() => {
      this.gathering = false;
      this.socket.uncork();
    });
  }

  /**
   * A reply the tab asked for (`requested`) does not count against the cap
   * (todo 836): 100,000 lines of backscroll is about 11.7 MB, and the tab that
   * asked for it was closed by the next push behind it.
   */
  send(text: string, requested = false): void {
    if (!this.open) return;
    if (!this.roomToWrite()) return;
    const bytes = this.textFrame(Buffer.from(text, 'utf8'));
    this.write(bytes, requested);
  }

  private textFrame(payload: Buffer): Buffer {
    if (!this.deflate || payload.length < this.options.deflateMinBytes) {
      return this.frameOf(OPCODE.text, payload);
    }
    const deflated = deflateRawSync(payload, { finishFlush: zlib.Z_SYNC_FLUSH });
    return this.frameOf(
      OPCODE.text,
      deflated.subarray(0, deflated.length - DEFLATE_TAIL.length),
      true
    );
  }

  /** A frame from this side: masked with fresh bytes from a client, as the RFC asks. */
  private frameOf(opcode: number, payload: Buffer, compressed = false): Buffer {
    return frame(opcode, payload, compressed, this.side === 'client' ? randomBytes(4) : null);
  }

  /**
   * A peer that is not draining what it is sent is closed rather than
   * buffered for. 1008 is the policy code: nothing about the frames was
   * wrong, the tab simply stopped taking them.
   */
  private roomToWrite(): boolean {
    if (this.buffered - this.requested <= this.options.maxBufferedBytes) return true;
    this.close(1008, 'not reading');
    return false;
  }

  ping(): void {
    if (!this.open) return;
    this.write(this.frameOf(OPCODE.ping, Buffer.alloc(0)));
  }

  /**
   * Say goodbye and end the stream. A close frame goes out once; the stream
   * is ended behind it rather than held open for the peer's echo, because a
   * peer that has gone never echoes and the server is the one holding a
   * socket for it.
   */
  close(code = 1000, reason = ''): void {
    if (this.closeSent || this.closed) return;
    this.closeSent = true;
    this.saidGoodbye = { code, reason };
    const text = Buffer.from(reason, 'utf8').subarray(0, 123);
    const payload = Buffer.alloc(2 + text.length);
    payload.writeUInt16BE(code, 0);
    text.copy(payload, 2);
    // `pump` ends the stream once the frame has been handed over.
    this.write(this.frameOf(OPCODE.close, payload));
    setTimeout(() => this.socket.destroy(), CLOSE_GRACE_MS).unref();
  }

  private ended(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose?.(code, reason);
  }

  /** Refuse the peer: close with the code that says why, and stop reading. */
  private fail(code: number, reason: string): void {
    this.buffer = Buffer.alloc(0);
    this.fragments = null;
    this.close(code, reason);
  }

  private feed(chunk: Buffer): void {
    if (this.closeSent) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    for (;;) {
      if (this.buffer.length < 2) return;
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      // RSV1 is the compressed bit, on a message's first frame only, and only
      // once agreed; RSV2 and RSV3 mean nothing here.
      const deflated = (b0 & RSV1) !== 0;
      if ((b0 & 0x30) !== 0) return this.fail(1002, 'reserved bits set');
      if (deflated && (!this.deflate || opcode === OPCODE.continuation || opcode >= 0x8)) {
        return this.fail(1002, 'reserved bits set');
      }
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        const wide = this.buffer.readBigUInt64BE(2);
        if (wide > BigInt(this.options.maxMessageBytes))
          return this.fail(1009, 'message too large');
        length = Number(wide);
        offset = 10;
      }
      // A client's frames are masked and a server's are not; that is the
      // protocol, and either the other way is a peer that is not our bridge.
      if (this.side === 'server' && !masked) return this.fail(1002, 'client frame not masked');
      if (this.side === 'client' && masked) return this.fail(1002, 'server frame masked');
      if (length > this.options.maxMessageBytes) return this.fail(1009, 'message too large');
      const maskBytes = masked ? 4 : 0;
      if (this.buffer.length < offset + maskBytes + length) return;

      const payload = Buffer.from(
        this.buffer.subarray(offset + maskBytes, offset + maskBytes + length)
      );
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        for (let i = 0; i < payload.length; i += 1) payload[i] = payload[i]! ^ mask[i & 3]!;
      }
      this.buffer = this.buffer.subarray(offset + maskBytes + length);

      if (opcode >= 0x8) {
        if (!fin || length > 125) return this.fail(1002, 'control frame malformed');
        this.control(opcode, payload);
        if (this.closeSent) return;
        continue;
      }

      if (opcode === OPCODE.binary) return this.fail(1003, 'binary frames are not accepted');
      if (opcode !== OPCODE.text && opcode !== OPCODE.continuation) {
        return this.fail(1002, 'unknown opcode');
      }
      if (opcode === OPCODE.text && this.fragments !== null) {
        return this.fail(1002, 'new message inside a fragmented one');
      }
      if (opcode === OPCODE.continuation && this.fragments === null) {
        return this.fail(1002, 'continuation with nothing to continue');
      }

      if (fin && this.fragments === null) {
        this.deliver(payload, deflated);
        continue;
      }
      if (this.fragments === null) this.fragmentsDeflated = deflated;
      this.fragments ??= [];
      this.fragments.push(payload);
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > this.options.maxMessageBytes) {
        return this.fail(1009, 'message too large');
      }
      if (fin) {
        const whole = Buffer.concat(this.fragments);
        this.fragments = null;
        this.fragmentBytes = 0;
        this.deliver(whole, this.fragmentsDeflated);
      }
    }
  }

  private control(opcode: number, payload: Buffer): void {
    if (opcode === OPCODE.close) {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
      // Echo the close; the peer's own code and reason are what is reported.
      this.close(code === 1005 ? 1000 : code, '');
      this.ended(code, reason);
      return;
    }
    if (opcode === OPCODE.ping) {
      // Each ping is owed a pong, which counts against the cap like a send.
      if (!this.roomToWrite()) return;
      this.write(this.frameOf(OPCODE.pong, payload));
      return;
    }
    if (opcode === OPCODE.pong) {
      this.onPong?.();
      return;
    }
    this.fail(1002, 'unknown control opcode');
  }

  private deliver(payload: Buffer, deflated: boolean): void {
    let raw = payload;
    if (deflated) {
      try {
        raw = inflateRawSync(Buffer.concat([payload, DEFLATE_TAIL]), {
          finishFlush: zlib.Z_SYNC_FLUSH,
          maxOutputLength: this.options.maxMessageBytes
        });
      } catch (error) {
        const tooLarge = (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE';
        this.fail(tooLarge ? 1009 : 1007, tooLarge ? 'message too large' : 'not deflate data');
        return;
      }
    }
    let text: string;
    try {
      text = this.decoder.decode(raw);
    } catch {
      this.fail(1007, 'text frame is not UTF-8');
      return;
    }
    this.onMessage?.(text);
  }
}

/**
 * Finish the handshake on an upgrade request and hand back the connection.
 *
 * The caller has already decided the request may be upgraded — the path, the
 * credentials and the origin are its questions, not the protocol's.
 */
export function acceptUpgrade(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options: ConnectionOptions
): WebSocketConnection {
  const key = String(request.headers['sec-websocket-key'] ?? '');
  const deflate = offersDeflate(request);
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey(key)}`,
      ...(deflate ? [`Sec-WebSocket-Extensions: ${DEFLATE_RESPONSE}`] : []),
      '',
      ''
    ].join('\r\n')
  );
  const connection = new WebSocketConnection(socket, options, deflate);
  // Bytes that arrived with the upgrade are the first frames.
  if (head.length > 0) socket.unshift(head);
  return connection;
}

/** What dialling a server needs beyond the frame limits: how long the handshake may take. */
export interface DialOptions extends ConnectionOptions {
  timeoutMs: number;
}

/**
 * Dial a WebSocket server at `url` (`wss://` or `ws://`) and hand back the
 * connection once the server has accepted the handshake. It offers
 * `permessage-deflate` as a browser does, each message on its own. A
 * refusal, a wrong accept key or a handshake past `timeoutMs` rejects with
 * what happened; the socket is destroyed either way.
 */
export function connectWebSocket(url: string, options: DialOptions): Promise<WebSocketConnection> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      reject(new Error(`${url} is not an address`));
      return;
    }
    const secure = target.protocol === 'wss:';
    if (!secure && target.protocol !== 'ws:') {
      reject(new Error(`${url} is not a WebSocket address`));
      return;
    }
    const key = randomBytes(16).toString('base64');
    const request = (secure ? https : http).request({
      hostname: target.hostname.replace(/^\[|\]$/g, ''),
      port: target.port === '' ? (secure ? 443 : 80) : Number(target.port),
      path: `${target.pathname}${target.search}`,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Extensions': DEFLATE_RESPONSE
      },
      timeout: options.timeoutMs
    });
    let settled = false;
    const fail = (reason: string): void => {
      if (settled) return;
      settled = true;
      request.destroy();
      reject(new Error(reason));
    };
    request.on('timeout', () =>
      fail(`${target.host} did not answer within ${Math.round(options.timeoutMs / 1000)} s`)
    );
    request.on('error', (error) => fail(`${target.host} could not be reached: ${error.message}`));
    request.on('response', (response) => {
      response.resume();
      fail(`${target.host} answered ${response.statusCode ?? 'nothing'} instead of a WebSocket`);
    });
    request.on('upgrade', (response, socket, head) => {
      if (settled) {
        socket.destroy();
        return;
      }
      if (response.headers['sec-websocket-accept'] !== acceptKey(key)) {
        socket.destroy();
        fail(`${target.host} answered the handshake with the wrong key`);
        return;
      }
      settled = true;
      socket.setTimeout(0);
      const deflate =
        String(response.headers['sec-websocket-extensions'] ?? '')
          .split(';')[0]!
          .trim()
          .toLowerCase() === 'permessage-deflate';
      const connection = new WebSocketConnection(socket, options, deflate, 'client');
      if (head.length > 0) socket.unshift(head);
      resolve(connection);
    });
    request.end();
  });
}
