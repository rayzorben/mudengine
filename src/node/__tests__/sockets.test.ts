import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import { constants as zlibConstants, deflateRawSync, inflateRawSync } from 'node:zlib';

import {
  acceptKey,
  acceptUpgrade,
  connectWebSocket,
  frame,
  isWebSocketUpgrade,
  OPCODE,
  WebSocketConnection
} from '../sockets';

/**
 * The server side of RFC 6455, proved against the client Node ships — a real
 * browser-grade `WebSocket` on the other end of a real TCP socket — and, for
 * the refusals, against raw frames written by hand, because a compliant
 * client cannot be made to send a malformed one.
 */
const GENEROUS = {
  maxMessageBytes: 1024 * 1024,
  maxBufferedBytes: 64 * 1024 * 1024,
  deflateMinBytes: 256
};

let server: http.Server;
let port = 0;
let accepted: WebSocketConnection[] = [];
let options = GENEROUS;

beforeEach(async () => {
  accepted = [];
  options = GENEROUS;
  server = http.createServer((_request, response) => {
    response.writeHead(404);
    response.end();
  });
  server.on('upgrade', (request, socket, head) => {
    if (!isWebSocketUpgrade(request)) {
      socket.destroy();
      return;
    }
    accepted.push(acceptUpgrade(request, socket, head, options));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  for (const connection of accepted) connection.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const open = (): Promise<WebSocket> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error('the client could not connect'));
  });

const closed = (ws: WebSocket): Promise<{ code: number }> =>
  new Promise((resolve) => {
    ws.onclose = (event) => resolve({ code: event.code });
  });

const nextMessage = (connection: WebSocketConnection): Promise<string> =>
  new Promise((resolve) => {
    connection.onMessage = (text) => resolve(text);
  });

describe('the handshake', () => {
  it('computes the accept key the RFC gives as its example', () => {
    expect(acceptKey('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });

  it('recognises an upgrade and nothing else', () => {
    const request = (headers: Record<string, string>): http.IncomingMessage =>
      ({ headers }) as unknown as http.IncomingMessage;
    expect(
      isWebSocketUpgrade(
        request({
          upgrade: 'websocket',
          connection: 'keep-alive, Upgrade',
          'sec-websocket-key': 'x',
          'sec-websocket-version': '13'
        })
      )
    ).toBe(true);
    expect(isWebSocketUpgrade(request({ connection: 'Upgrade' }))).toBe(false);
    expect(
      isWebSocketUpgrade(
        request({ upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '8' })
      )
    ).toBe(false);
  });
});

describe('a compliant client', () => {
  it('sends text the server reads, and reads text the server sends', async () => {
    const ws = await open();
    const connection = accepted[0]!;
    const heard = nextMessage(connection);
    ws.send('hello from the tab');
    expect(await heard).toBe('hello from the tab');

    const replied = new Promise<string>((resolve) => {
      ws.onmessage = (event) => resolve(String(event.data));
    });
    connection.send('hello from the client');
    expect(await replied).toBe('hello from the client');
    ws.close();
  });

  it('carries a message longer than a short frame and one longer than a medium frame', async () => {
    const ws = await open();
    const connection = accepted[0]!;
    const medium = 'm'.repeat(70000);
    const heard = nextMessage(connection);
    ws.send(medium);
    expect((await heard).length).toBe(70000);

    const replied = new Promise<string>((resolve) => {
      ws.onmessage = (event) => resolve(String(event.data));
    });
    connection.send(medium);
    expect((await replied).length).toBe(70000);
    ws.close();
  });

  it('answers a ping with a pong the server hears', async () => {
    const ws = await open();
    const connection = accepted[0]!;
    const pong = new Promise<void>((resolve) => {
      connection.onPong = () => resolve();
    });
    connection.ping();
    await pong;
    ws.close();
  });

  it('closes cleanly from either side, once', async () => {
    const ws = await open();
    const connection = accepted[0]!;
    let closes = 0;
    const gone = new Promise<number>((resolve) => {
      connection.onClose = (code) => {
        closes += 1;
        resolve(code);
      };
    });
    ws.close(1000, 'done');
    expect(await gone).toBe(1000);
    expect(connection.open).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closes).toBe(1);

    const ws2 = await open();
    const connection2 = accepted[1]!;
    const event = closed(ws2);
    connection2.close(1001, 'going away');
    expect((await event).code).toBe(1001);
  });

  it('is refused a message over the cap with 1009', async () => {
    options = { ...GENEROUS, maxMessageBytes: 100 };
    const ws = await open();
    const event = closed(ws);
    ws.send('x'.repeat(200));
    expect((await event).code).toBe(1009);
  });

  it('is refused a binary frame with 1003', async () => {
    const ws = await open();
    const event = closed(ws);
    ws.send(new Uint8Array([1, 2, 3]));
    expect((await event).code).toBe(1003);
  });
});

/**
 * A raw client, for the frames a compliant one cannot be made to send. It
 * performs the handshake by hand and then writes bytes.
 */
async function rawClient(
  extensions?: string
): Promise<{ socket: net.Socket; closeCode: Promise<number>; handshake: string }> {
  const socket = net.connect(port, '127.0.0.1');
  await new Promise<void>((resolve) => socket.once('connect', resolve));
  socket.write(
    [
      'GET /ws HTTP/1.1',
      `Host: 127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Version: 13',
      ...(extensions === undefined ? [] : [`Sec-WebSocket-Extensions: ${extensions}`]),
      '',
      ''
    ].join('\r\n')
  );
  const handshake = await new Promise<string>((resolve) =>
    socket.once('data', (chunk) => resolve(chunk.toString('latin1')))
  );
  expect(handshake.startsWith('HTTP/1.1 101')).toBe(true);
  const closeCode = new Promise<number>((resolve) => {
    let seen = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      seen = Buffer.concat([seen, chunk]);
      if (seen.length >= 4 && (seen[0]! & 0x0f) === OPCODE.close) resolve(seen.readUInt16BE(2));
    });
  });
  return { socket, closeCode, handshake };
}

/** A masked client frame, which is what the protocol requires of a client. */
function masked(opcode: number, payload: Buffer, fin = true, deflated = false): Buffer {
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i += 1) body[i] = body[i]! ^ mask[i & 3]!;
  const head = Buffer.from([(fin ? 0x80 : 0) | (deflated ? 0x40 : 0) | opcode, 0x80 | body.length]);
  return Buffer.concat([head, mask, body]);
}

/** The code running has returned, so what it wrote has been passed to the stream (`gather`). */
const turnEnded = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('what one turn of the loop writes', () => {
  /*
   * OCI, 2026-12-12: a read of the game socket queued a frame for each line
   * and each change of the character, and each was its own write to the tab's
   * socket ahead of the command the read decided.
   */
  it('reaches the socket as one write, after the code that wrote it has returned', async () => {
    const { Duplex } = await import('node:stream');
    const writes: number[] = [];
    const tab = new Duplex({
      read() {},
      writev(chunks, callback) {
        writes.push(chunks.length);
        callback();
      }
    });
    const connection = new WebSocketConnection(tab, GENEROUS);
    for (const line of ['one', 'two', 'three']) connection.send(line);
    // Nothing has been written while the sender is still running.
    expect(writes).toEqual([]);
    await turnEnded();
    expect(writes).toEqual([3]);
    // The next turn's frames are a write of their own.
    connection.send('four');
    await turnEnded();
    expect(writes).toEqual([3, 1]);
    expect(connection.left).toBe(connection.sent);
    tab.destroy();
  });
});

describe('a peer that stops reading', () => {
  it('is closed with 1008 once the cap is reached, rather than buffered for', async () => {
    /*
     * A stream whose write side never drains: `_write` never calls back, so
     * every byte queues and `writableLength` climbs. Deterministic where a
     * real socket's kernel buffer is not.
     */
    const { Duplex } = await import('node:stream');
    const stalled = new Duplex({
      read() {},
      write(_chunk, _encoding, _callback) {
        // Never called back: the peer is not taking anything.
      }
    });
    const connection = new WebSocketConnection(stalled, {
      maxMessageBytes: 1024,
      maxBufferedBytes: 2048,
      deflateMinBytes: 256
    });
    let ended: { code: number; reason: string } | null = null;
    connection.onClose = (code, reason) => {
      ended = { code, reason };
    };
    connection.send('x'.repeat(1500));
    expect(connection.open).toBe(true);
    connection.send('x'.repeat(1500));
    connection.send('one more');
    expect(connection.open).toBe(false);
    stalled.destroy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ended).toEqual({ code: 1008, reason: 'not reading' });
  });
  it('says how much it was handed and how much of that has left', async () => {
    // Each write waits to be taken, as bytes do behind a peer reading slowly.
    const { Duplex } = await import('node:stream');
    const taken: Array<() => void> = [];
    const slow = new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        taken.push(callback);
      }
    });
    const connection = new WebSocketConnection(slow, GENEROUS);
    expect([connection.sent, connection.left]).toEqual([0, 0]);
    connection.send('x'.repeat(100));
    connection.ping();
    // A 100-byte text frame and an empty ping, two bytes of header each.
    expect([connection.sent, connection.left]).toEqual([104, 0]);
    // Both wait in the stream until the code that wrote them has returned.
    expect(taken).toHaveLength(0);
    await turnEnded();
    taken.shift()!();
    expect(connection.left).toBe(102);
    taken.shift()!();
    expect(connection.left).toBe(104);
    slow.destroy();
  });
  it('hands a large frame over in slices, so what has left moves while a slow peer takes it', async () => {
    const { Duplex } = await import('node:stream');
    const taken: Array<() => void> = [];
    const sizes: number[] = [];
    const slow = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, callback) {
        sizes.push(chunk.length);
        taken.push(callback);
      }
    });
    // No deflate was agreed, so the megabyte is one frame of a megabyte.
    const connection = new WebSocketConnection(slow, GENEROUS);
    connection.send('x'.repeat(1_000_000), true);
    connection.ping();
    await turnEnded();
    const lefts: number[] = [];
    while (taken.length > 0) {
      taken.shift()!();
      await new Promise((resolve) => setImmediate(resolve));
      lefts.push(connection.left);
    }
    expect(Math.max(...sizes)).toBeLessThanOrEqual(65_536);
    // It moved many times on the way, and ended with everything gone, the ping last.
    expect(new Set(lefts).size).toBeGreaterThan(8);
    expect(lefts.at(-1)).toBe(connection.sent);
    expect(sizes.at(-1)).toBe(2);
    slow.destroy();
  });
  it('is closed once the pongs owed to its pings reach the cap', async () => {
    /*
     * Every ping is owed a pong carrying its payload. A peer that pings and
     * never reads would otherwise grow the queue a pong at a time, with no
     * text frame ever sent to meet the cap.
     */
    const { Duplex } = await import('node:stream');
    const stalled = new Duplex({
      read() {},
      write(_chunk, _encoding, _callback) {
        // Never called back: the peer is not taking anything.
      }
    });
    const connection = new WebSocketConnection(stalled, {
      maxMessageBytes: 1024,
      maxBufferedBytes: 2048,
      deflateMinBytes: 256
    });
    let ended: { code: number; reason: string } | null = null;
    connection.onClose = (code, reason) => {
      ended = { code, reason };
    };
    const ping = masked(OPCODE.ping, Buffer.alloc(125, 0x61));
    for (let i = 0; i < 100; i += 1) stalled.push(ping);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(stalled.writableLength).toBeLessThan(2048 + 2 * 256);
    expect(connection.open).toBe(false);
    stalled.destroy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ended).toEqual({ code: 1008, reason: 'not reading' });
  });
});

describe('a peer that is not a browser', () => {
  it('is refused an unmasked frame with 1002', async () => {
    const { socket, closeCode } = await rawClient();
    socket.write(frame(OPCODE.text, Buffer.from('unmasked')));
    expect(await closeCode).toBe(1002);
    socket.destroy();
  });

  it('is refused a reserved bit with 1002', async () => {
    const { socket, closeCode } = await rawClient();
    const bad = masked(OPCODE.text, Buffer.from('x'));
    bad[0] = bad[0]! | 0x40;
    socket.write(bad);
    expect(await closeCode).toBe(1002);
    socket.destroy();
  });

  it('is refused invalid UTF-8 with 1007', async () => {
    const { socket, closeCode } = await rawClient();
    socket.write(masked(OPCODE.text, Buffer.from([0xff, 0xfe])));
    expect(await closeCode).toBe(1007);
    socket.destroy();
  });

  it('is refused a continuation with nothing to continue with 1002', async () => {
    const { socket, closeCode } = await rawClient();
    socket.write(masked(OPCODE.continuation, Buffer.from('tail')));
    expect(await closeCode).toBe(1002);
    socket.destroy();
  });

  it('has a fragmented message reassembled in order', async () => {
    const { socket } = await rawClient();
    const connection = accepted[0]!;
    const heard = nextMessage(connection);
    socket.write(masked(OPCODE.text, Buffer.from('one '), false));
    socket.write(masked(OPCODE.continuation, Buffer.from('two '), false));
    socket.write(masked(OPCODE.continuation, Buffer.from('three')));
    expect(await heard).toBe('one two three');
    socket.destroy();
  });

  it('has a ping answered with a pong carrying the same payload', async () => {
    const { socket } = await rawClient();
    const pong = new Promise<Buffer>((resolve) => {
      socket.on('data', (chunk) => {
        if ((chunk[0]! & 0x0f) === OPCODE.pong) resolve(chunk.subarray(2));
      });
    });
    socket.write(masked(OPCODE.ping, Buffer.from('are you there')));
    expect((await pong).toString()).toBe('are you there');
    socket.destroy();
  });
});

/* Todo 836: a tab is not closed by the reply it asked for. */
describe('a reply the tab asked for', () => {
  const stalledConnection = async () => {
    const { Duplex } = await import('node:stream');
    const stalled = new Duplex({
      read() {},
      write(_chunk, _encoding, _callback) {
        // Never called back: the reply is still on its way out.
      }
    });
    const connection = new WebSocketConnection(stalled, {
      maxMessageBytes: 1024,
      maxBufferedBytes: 2048,
      deflateMinBytes: 256
    });
    return { stalled, connection };
  };

  it('does not count against the cap, so the pushes behind it still go', async () => {
    const { stalled, connection } = await stalledConnection();
    // The backscroll a tab asks for on connecting, far over the cap.
    connection.send('x'.repeat(12_000), true);
    connection.send('a push');
    connection.send('another push');
    expect(connection.open).toBe(true);
    stalled.destroy();
  });

  it('still closes a tab that stops taking what it did not ask for', async () => {
    const { stalled, connection } = await stalledConnection();
    connection.send('x'.repeat(12_000), true);
    connection.send('x'.repeat(1500));
    connection.send('x'.repeat(1500));
    connection.send('one more');
    expect(connection.open).toBe(false);
    stalled.destroy();
  });
});

describe('a reply the tab took', () => {
  it('stops being excused once written, so a tab that then stalls is still closed', async () => {
    const { Duplex } = await import('node:stream');
    let taking = true;
    const peer = new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        // Takes what it is sent until it stops, then never calls back again.
        if (taking) callback();
      }
    });
    const connection = new WebSocketConnection(peer, {
      maxMessageBytes: 1024,
      maxBufferedBytes: 2048,
      deflateMinBytes: 256
    });
    // Many small replies, all taken: none of them excuses anything later.
    for (let n = 0; n < 20; n += 1) connection.send('x'.repeat(500), true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(connection.open).toBe(true);
    taking = false;
    connection.send('x'.repeat(1500));
    connection.send('x'.repeat(1500));
    connection.send('one more');
    expect(connection.open).toBe(false);
    peer.destroy();
  });
});

/** A message deflated as RFC 7692 sends it: the sync flush's tail taken off. */
function deflated(text: string): Buffer {
  const out = deflateRawSync(Buffer.from(text), { finishFlush: zlibConstants.Z_SYNC_FLUSH });
  return out.subarray(0, out.length - 4);
}

/** The first whole frame the server sends after the handshake. */
function nextFrame(socket: net.Socket): Promise<{ rsv1: boolean; payload: Buffer }> {
  return new Promise((resolve) => {
    let seen = Buffer.alloc(0);
    const take = (chunk: Buffer): void => {
      seen = Buffer.concat([seen, chunk]);
      if (seen.length < 2) return;
      let length = seen[1]! & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (seen.length < 4) return;
        length = seen.readUInt16BE(2);
        offset = 4;
      }
      if (seen.length < offset + length) return;
      socket.off('data', take);
      resolve({ rsv1: (seen[0]! & 0x40) !== 0, payload: seen.subarray(offset, offset + length) });
    };
    socket.on('data', take);
  });
}

describe('permessage-deflate', () => {
  it('is agreed when the browser offers it, each message on its own', async () => {
    const { socket, handshake } = await rawClient('permessage-deflate; client_max_window_bits');
    expect(handshake).toContain(
      'Sec-WebSocket-Extensions: permessage-deflate; server_no_context_takeover; client_no_context_takeover'
    );
    socket.destroy();
  });

  it('is not agreed when nothing offers it', async () => {
    const { socket, handshake } = await rawClient();
    expect(handshake).not.toContain('Sec-WebSocket-Extensions');
    socket.destroy();
  });

  it('sends a long message deflated and a short one as it is', async () => {
    const { socket } = await rawClient('permessage-deflate');
    const connection = accepted[0]!;
    const long = JSON.stringify({ room: 'Town Square '.repeat(60) });
    const first = nextFrame(socket);
    connection.send(long);
    const sent = await first;
    expect(sent.rsv1).toBe(true);
    expect(sent.payload.length).toBeLessThan(long.length / 4);
    expect(
      inflateRawSync(Buffer.concat([sent.payload, Buffer.from([0, 0, 0xff, 0xff])]), {
        finishFlush: zlibConstants.Z_SYNC_FLUSH
      }).toString()
    ).toBe(long);

    const second = nextFrame(socket);
    connection.send('{"k":"beat"}');
    expect(await second).toEqual({ rsv1: false, payload: Buffer.from('{"k":"beat"}') });
    socket.destroy();
  });

  it('reads a message the browser deflated', async () => {
    const { socket } = await rawClient('permessage-deflate');
    const heard = nextMessage(accepted[0]!);
    socket.write(masked(OPCODE.text, deflated('{"k":"ack","n":3}'), true, true));
    expect(await heard).toBe('{"k":"ack","n":3}');
    socket.destroy();
  });

  it('refuses a deflated message nobody agreed to', async () => {
    const { socket, closeCode } = await rawClient();
    socket.write(masked(OPCODE.text, deflated('x'), true, true));
    expect(await closeCode).toBe(1002);
  });

  it('refuses a deflated message that inflates past the cap', async () => {
    options = { ...GENEROUS, maxMessageBytes: 1024 };
    const { socket, closeCode } = await rawClient('permessage-deflate');
    const bomb = deflated('a'.repeat(5000));
    expect(bomb.length).toBeLessThan(126);
    socket.write(masked(OPCODE.text, bomb, true, true));
    expect(await closeCode).toBe(1009);
  });
});

describe('the client side', () => {
  const dial = (): Promise<WebSocketConnection> =>
    connectWebSocket(`ws://127.0.0.1:${port}/ws`, { ...GENEROUS, timeoutMs: 5000 });

  it('masks what it sends and reads what the server sends, deflated or not', async () => {
    const client = await dial();
    const connection = accepted[0]!;
    const long = JSON.stringify({ room: 'Town Square '.repeat(60) });
    const atServer = nextMessage(connection);
    client.send(long);
    expect(await atServer).toBe(long);
    const atClient = nextMessage(client);
    connection.send(long);
    expect(await atClient).toBe(long);
    const short = nextMessage(client);
    connection.send('{"k":"beat"}');
    expect(await short).toBe('{"k":"beat"}');
    client.close();
  });

  it('hears the pong to its own ping', async () => {
    const client = await dial();
    const pong = new Promise<void>((resolve) => {
      client.onPong = resolve;
    });
    client.ping();
    await pong;
    client.close();
  });

  it('is refused by a server that answers without upgrading', async () => {
    server.removeAllListeners('upgrade');
    server.on('upgrade', (_request, socket: net.Socket) => {
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
    });
    await expect(dial()).rejects.toThrow(/403|could not be reached/);
  });

  it('refuses a masked frame from the server with 1002', async () => {
    const raw: net.Socket[] = [];
    server.removeAllListeners('upgrade');
    server.on('upgrade', (request: http.IncomingMessage, socket: net.Socket) => {
      raw.push(socket);
      // The close frame the client sends is answered by ending this half.
      socket.on('data', () => socket.end());
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${acceptKey(String(request.headers['sec-websocket-key']))}`,
          '',
          ''
        ].join('\r\n')
      );
    });
    const client = await dial();
    const closedWith = new Promise<number>((resolve) => {
      client.onClose = (code) => resolve(code);
    });
    raw[0]!.write(frame(OPCODE.text, Buffer.from('x'), false, Buffer.from([1, 2, 3, 4])));
    expect(await closedWith).toBe(1002);
    raw[0]!.destroy();
  });
});
