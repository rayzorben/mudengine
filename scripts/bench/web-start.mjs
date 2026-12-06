/**
 * How long a browser tab waits for its first console after the client
 * restarts, over a link of a given speed.
 *
 *   npm run bench:web [-- --mbit 2,10] [--characters 7] [--names 7]
 *                     [--attach 750000] [--root <another checkout>] [--cap 120]
 *                     [--scale 1]
 *
 * The real tab sessions and WebSocket (`host/web/tabs.ts`, `node/sockets.ts`)
 * serve a stand-in for the page over loopback: it says hello, asks for what a
 * new window asks for (an attach, a portrait and the realm's names for each
 * character), acks each second, answers a ping when it reaches it in the
 * stream, gives a silent socket up as `webLink.ts` does, and dials again when
 * it is closed. It reads no faster than the link allows. Meanwhile the
 * characters go on playing: the tab is pushed console output throughout.
 *
 * `--root` runs the same page against another checkout's sources, which is
 * how a change is compared. 2026-12-06, 7 characters at 2 Mbit/s: before, the
 * tab was started over 5 times in 120 s and never had every reply (29.4 MB on
 * the socket); after, every reply in 5.4 s (1.7 MB) and the portraits, 7.7 MB
 * over HTTP, in 38 s. `--names 35` is what the page asked before
 * `useNameIndexes` asked once for each realm.
 */
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync, constants as zlib } from 'node:zlib';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1];
};
const root = path.resolve(flag('root', '.'));
const rates = String(flag('mbit', '2,10')).split(',').map(Number);
const characters = Number(flag('characters', 7));
const namesAsked = Number(flag('names', characters));
const capSeconds = Number(flag('cap', 120));
/** Above 1 the clocks run faster and the link with them; the kernel's buffers do not shrink. */
const scale = Number(flag('scale', 1));

const from = (relative) => import(pathToFileURL(path.join(root, relative)).href);
const { acceptUpgrade } = await from('src/node/sockets.ts');
const { TabSessions } = await from('src/main/host/web/tabs.ts');
const { tuning } = await from('src/main/app/tuning.ts');
// A checkout from before pictures went over HTTP has no store, and sends them on the socket.
const pictures = await from('src/main/host/web/pictures.ts').catch(() => null);

/** Console text as the game prints it: words, colours, about a fifth its size deflated. */
function consoleText(chars, seed) {
  const words =
    'the a orc kobold attacks you for damage hits misses north south exits obvious gold copper drops dead experience gained moves into room from above below spell cast heal'.split(
      ' '
    );
  let state = seed;
  const next = () => (state = (state * 1103515245 + 12345) & 0x7fffffff);
  const out = [];
  let length = 0;
  while (length < chars) {
    const word =
      next() % 7 === 0 ? `\u001b[1;3${next() % 8}m${next() % 500}` : words[next() % words.length];
    out.push(word);
    length += word.length + 1;
  }
  return out.join(' ');
}

const PORTRAITS = Array.from({ length: characters }, () => randomBytes(1_100_000));
/** An attach is about 750,000 characters; 100,000 lines of backscroll is about 11.7 million. */
const attachChars = Number(flag('attach', 750_000));
const ATTACH = Array.from({ length: characters }, (_, index) =>
  consoleText(attachChars, index + 1)
);
const NAMES = { items: consoleText(122_000, 99).split(' ') };

/** What one run found. */
async function run(mbit) {
  const drawn = pictures
    ? new pictures.DrawnPictures(() => ({ linkChars: 16_384, bytes: 67_108_864 }))
    : null;
  const answer = (tabs, tab, request) => {
    if (request.k !== 'invoke') return;
    const which = Number(request.a[0]);
    const result =
      request.c === 'sessions:attach'
        ? { backscroll: { text: ATTACH[which] } }
        : request.c === 'art:portrait'
          ? {
              picture: `data:image/png;base64,${PORTRAITS[which].toString('base64')}`,
              status: { kind: 'drawn' }
            }
          : NAMES;
    tabs.reply(tab, request.c, { k: 'reply', id: request.id, r: result });
  };
  const open = new Set();
  const events = {
    opened: (tab) => {
      tab.outbox.markReady();
      open.add(tab);
    },
    request: (tab, request) => answer(tabs, tab, request),
    ended: (id) => {
      for (const tab of open) if (tab.id === id) open.delete(tab);
    },
    report: () => {},
    crash: () => {},
    log: () => {}
  };
  const tabs = drawn ? new TabSessions(2, events, drawn) : new TabSessions(2, events);

  const server = http.createServer((request, response) => {
    const name = /^\/drawn\/(.+)$/.exec(request.url ?? '')?.[1];
    const bytes = name && drawn ? drawn.bytesOf(name) : null;
    if (!bytes) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Length': String(bytes.length) }).end(bytes);
  });
  const web = tuning().web;
  server.on('upgrade', (request, socket, head) =>
    tabs.connect(
      acceptUpgrade(request, socket, head, {
        maxMessageBytes: web.maxMessageBytes,
        maxBufferedBytes: web.maxBufferedBytes,
        deflateMinBytes: web.deflateMinBytes
      }),
      'bench'
    )
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const pingMs = web.pingIntervalMs / scale;
  const sweeping = setInterval(() => tabs.sweep(web.pingIntervalMs), pingMs);
  // Seven characters fighting send a tab about 40 KB a second before it is deflated.
  const playing = setInterval(() => {
    for (const tab of open)
      tabs.push(tab, { k: 'push', c: 'session:data', p: consoleText(4000, Date.now() & 0xffff) });
  }, 100 / scale);

  /** The link: every socket of the page reads from one allowance. */
  const bytesPerTick = Math.floor((mbit * 125_000 * scale) / 50);
  const readers = new Set();
  const ticking = setInterval(() => {
    let allowance = bytesPerTick;
    for (const reader of [...readers]) {
      while (allowance > 0) {
        const chunk = reader.socket.read(
          Math.min(allowance, reader.socket.readableLength) || undefined
        );
        if (chunk === null || chunk.length === 0) break;
        const taken = chunk.subarray(0, allowance);
        // What the allowance did not cover goes back for the next tick.
        if (taken.length < chunk.length) reader.socket.unshift(chunk.subarray(taken.length));
        allowance -= taken.length;
        reader.take(taken);
      }
    }
  }, 20);

  const started = Date.now();
  const seconds = () => ((Date.now() - started) * scale) / 1000;
  const found = {
    mbit,
    console: null,
    replies: null,
    portraits: null,
    startedOver: 0,
    closes: 0,
    socketBytes: 0,
    httpBytes: 0
  };
  let done = () => {};
  const finished = new Promise((resolve) => (done = resolve));
  const cap = setTimeout(done, (capSeconds * 1000) / scale);

  /** One picture over HTTP, on the same link. */
  const load = (address) =>
    new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.pause();
      let head = null;
      let got = 0;
      let buffer = Buffer.alloc(0);
      const reader = {
        socket,
        take: (chunk) => {
          found.httpBytes += chunk.length;
          if (head !== null) {
            got += chunk.length;
          } else {
            buffer = Buffer.concat([buffer, chunk]);
            const end = buffer.indexOf('\r\n\r\n');
            if (end === -1) return;
            head = Number(
              /content-length: (\d+)/i.exec(buffer.subarray(0, end).toString())?.[1] ?? 0
            );
            got = buffer.length - end - 4;
          }
          if (got >= head) {
            readers.delete(reader);
            socket.destroy();
            resolve();
          }
        }
      };
      readers.add(reader);
      socket.write(`GET ${address} HTTP/1.1\r\nHost: bench\r\nConnection: close\r\n\r\n`);
    });

  /** The page, across its sockets. */
  const page = { tab: null, key: null, last: 0, attached: 0, replies: 0, parts: [], loading: [] };
  const expected = () => 2 * characters + namesAsked;
  const dial = () => {
    const socket = net.connect(port, '127.0.0.1');
    socket.pause();
    let handshaken = false;
    let buffer = Buffer.alloc(0);
    let heardAt = Date.now();
    let quietFor = null;
    let over = false;
    const sendFrame = (opcode, payload) => {
      const mask = randomBytes(4);
      const body = Buffer.from(payload);
      for (let i = 0; i < body.length; i += 1) body[i] ^= mask[i & 3];
      const head =
        body.length < 126
          ? Buffer.from([0x80 | opcode, 0x80 | body.length])
          : Buffer.from([0x80 | opcode, 0x80 | 126, body.length >> 8, body.length & 0xff]);
      socket.write(Buffer.concat([head, mask, body]));
    };
    const say = (message) => sendFrame(0x1, Buffer.from(JSON.stringify(message)));
    const acking = setInterval(() => {
      if (over) return;
      // `webLink.ts`: a socket that has said nothing for two beats is given up.
      if (quietFor !== null && Date.now() - heardAt > quietFor) {
        end();
        return;
      }
      if (handshaken && page.last > 0) say({ k: 'ack', n: page.last });
    }, 1000 / scale);
    const end = () => {
      if (over) return;
      over = true;
      clearInterval(acking);
      readers.delete(reader);
      socket.destroy();
      found.closes += 1;
      dial();
    };
    const message = (frame) => {
      heardAt = Date.now();
      if (frame.k === 'welcome') {
        if (!frame.resumed) {
          if (page.tab !== null) found.startedOver += 1;
          Object.assign(page, { last: 0, attached: 0, replies: 0, parts: [] });
          let q = 0;
          const ask = (c, which) => say({ k: 'invoke', q: (q += 1), id: q, c, a: [which] });
          for (let which = 0; which < characters; which += 1) ask('sessions:attach', which);
          for (let which = 0; which < characters; which += 1) ask('art:portrait', which);
          for (let asked = 0; asked < namesAsked; asked += 1)
            ask('world:names', asked % characters);
        }
        page.tab = frame.tab;
        page.key = frame.key;
        return;
      }
      if (frame.k === 'beat') {
        quietFor = (2 * frame.next) / scale;
        return;
      }
      if (typeof frame.n !== 'number' || frame.n <= page.last) return;
      page.last = frame.n;
      if (frame.k === 'part') {
        page.parts.push(frame.t);
        if (frame.more) return;
        frame = JSON.parse(page.parts.join(''));
        page.parts = [];
      }
      if (frame.k !== 'reply') return;
      page.replies += 1;
      if (frame.r?.backscroll && (page.attached += 1) === 1) found.console ??= seconds();
      const picture = frame.r?.picture;
      if (typeof picture === 'string' && picture.startsWith('/drawn/'))
        page.loading.push(load(picture));
      if (page.replies === expected()) {
        found.replies ??= seconds();
        void Promise.all(page.loading).then(() => {
          found.portraits ??= seconds();
          done();
        });
      }
    };
    const reader = {
      socket,
      take: (chunk) => {
        found.socketBytes += chunk.length;
        buffer = Buffer.concat([buffer, chunk]);
        if (!handshaken) {
          const endOfHead = buffer.indexOf('\r\n\r\n');
          if (endOfHead === -1) return;
          handshaken = true;
          buffer = buffer.subarray(endOfHead + 4);
          say({ k: 'hello', tab: page.tab, key: page.key, last: page.last });
        }
        for (;;) {
          if (buffer.length < 2) return;
          const opcode = buffer[0] & 0x0f;
          let length = buffer[1] & 0x7f;
          let offset = 2;
          if (length === 126) {
            if (buffer.length < 4) return;
            length = buffer.readUInt16BE(2);
            offset = 4;
          } else if (length === 127) {
            if (buffer.length < 10) return;
            length = Number(buffer.readBigUInt64BE(2));
            offset = 10;
          }
          if (buffer.length < offset + length) return;
          const payload = buffer.subarray(offset, offset + length);
          const deflated = (buffer[0] & 0x40) !== 0;
          buffer = buffer.subarray(offset + length);
          if (opcode === 0x9) sendFrame(0xa, payload);
          else if (opcode === 0x8) return end();
          else if (opcode === 0x1) {
            const raw = deflated
              ? inflateRawSync(Buffer.concat([payload, Buffer.from([0, 0, 0xff, 0xff])]), {
                  finishFlush: zlib.Z_SYNC_FLUSH
                })
              : payload;
            message(JSON.parse(raw.toString('utf8')));
          }
        }
      }
    };
    readers.add(reader);
    socket.on('close', end);
    socket.on('error', () => {});
    const key = randomBytes(16).toString('base64');
    socket.write(
      [
        'GET /ws HTTP/1.1',
        'Host: bench',
        'Connection: Upgrade',
        'Upgrade: websocket',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Extensions: permessage-deflate; client_no_context_takeover; server_no_context_takeover',
        '',
        ''
      ].join('\r\n')
    );
  };
  dial();
  await finished;
  for (const timer of [sweeping, playing, ticking, cap]) clearInterval(timer);
  tabs.close();
  server.closeAllConnections();
  server.close();
  return found;
}

const shown = (value) => (value === null ? `not in ${capSeconds} s` : `${value.toFixed(1)} s`);
console.log(
  `${root}: ${characters} characters, ${namesAsked} asks for names, pictures ${pictures ? 'over HTTP' : 'on the socket'}`
);
for (const mbit of rates) {
  const found = await run(mbit);
  console.log(
    [
      `${mbit} Mbit/s`,
      `console ${shown(found.console)}`,
      `every reply ${shown(found.replies)}`,
      `portraits ${shown(found.portraits)}`,
      `started over ${found.startedOver}`,
      `sockets closed ${found.closes}`,
      `socket ${(found.socketBytes / 1e6).toFixed(1)} MB`,
      `http ${(found.httpBytes / 1e6).toFixed(1)} MB`
    ].join('  ')
  );
}
process.exit(0);
