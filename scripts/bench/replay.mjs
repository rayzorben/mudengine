/**
 * A recorded session's bytes through a real `SessionManager` over a loopback
 * socket, one chunk at a time: what each chunk holds main for, since every
 * character and every window waits while one is read.
 *
 * The fake host only replays. It answers no command, so this measures the
 * cost of reading and deciding and is no test of what was decided. The fights
 * the session asks for are copied as a worker thread would be sent them
 * (`v8.serialize`, what `postMessage` does) and answered with nothing, so the
 * setting up and the copying are counted and the trials are not.
 */
import fs from 'node:fs';
import net from 'node:net';
import v8 from 'node:v8';

import { medianMs } from './lib/measure.mjs';
import { percentile } from '../lib/cpuprofile.mjs';

const { SessionManager } = await import('../../src/main/session/SessionManager.ts');
const { WorldGraph } = await import('../../src/main/world/WorldGraph.ts');
const { DEFAULT_CONFIG } = await import('../../src/shared/config.ts');

/** The chunks the server sent, in order, as the capture recorded them. */
function chunksOf(file, limit) {
  const chunks = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"k":"in"')) continue;
    chunks.push(Buffer.from(JSON.parse(line).raw, 'base64'));
    if (chunks.length >= limit) break;
  }
  return chunks;
}

/** A character that heals, blesses and picks its attack spell, so each of those is asked on every update. */
function automation(world) {
  const castable = world.castableSpells().map((spell) => spell.name);
  const base = DEFAULT_CONFIG.automation;
  const blessing = (spell) => ({
    spell,
    target: 'self',
    minMana: 0,
    prioritizeOverHeal: false,
    inCombat: true
  });
  return {
    ...base,
    enabled: true,
    idle: { ...base.idle, enabled: false },
    onEnterRealm: [],
    rules: [],
    spells: {
      ...base.spells,
      heal: castable[0] ?? '',
      healBelow: 0.6,
      healBelowInCombat: 0.5,
      autoChooseHeal: true,
      autoChoose: true,
      blessings: castable.slice(1, 7).map(blessing)
    }
  };
}

/** Fights copied as a worker would be sent them, and answered with nothing on a later turn. */
function countingSimulator() {
  const counted = { runs: 0, bytes: 0, copyMs: 0, fields: '' };
  return {
    counted,
    run(input, done) {
      const began = performance.now();
      counted.bytes += v8.serialize({ id: counted.runs, input }).length;
      counted.copyMs += performance.now() - began;
      counted.runs += 1;
      // The hundredth fight's largest fields: by then the book is on its plain run of lairs.
      if (counted.runs === 100) {
        counted.fields = Object.entries(input)
          .map(([key, value]) => [key, v8.serialize(value ?? null).length])
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([key, bytes]) => `${key} ${bytes}`)
          .join(', ');
      }
      let dropped = false;
      setImmediate(() => {
        if (!dropped) done(null);
      });
      return () => {
        dropped = true;
      };
    }
  };
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

/** How long a chunk that reaches no sink is waited for before the next is sent. */
const NEGOTIATION_WAIT_MS = 100;

export async function replayBench({ worldFile, captureFile, limit }) {
  const world = WorldGraph.load(worldFile);
  const chunks = chunksOf(captureFile, limit);
  const simulator = countingSimulator();

  const sockets = [];
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined);
    sockets.push(socket);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  // The sink's `bytes` is the first thing a chunk reaches, so a turn asked for there ends with the chunk read.
  let arrived = () => undefined;
  let began = 0;
  let read = null;
  let lines = 0;
  let pushes = 0;
  let longest = { ms: 0, lines: 0 };
  const times = [];
  const sink = {
    bytes: () => {
      arrived();
      if (read !== null) return;
      began = performance.now();
      const linesBefore = lines;
      read = turn().then(() => {
        const took = performance.now() - began;
        times.push(took);
        if (took > longest.ms) longest = { ms: took, lines: lines - linesBefore };
        read = null;
      });
    },
    data: () => undefined,
    line: () => {
      lines += 1;
    },
    block: () => undefined,
    character: () => {
      pushes += 1;
    },
    players: () => undefined,
    command: () => undefined,
    state: () => undefined,
    dropped: () => undefined,
    redial: () => undefined,
    telnet: () => undefined,
    notice: () => undefined,
    automation: () => undefined,
    verdict: () => undefined,
    asks: () => undefined
  };
  const session = new SessionManager(sink, {
    world,
    automation: automation(world),
    simulator
  });

  const cpuBefore = process.cpuUsage();
  const wallBefore = performance.now();
  try {
    await session.connect({ host: '127.0.0.1', port: server.address().port, encoding: 'cp437' });
    while (sockets.length === 0) await turn();
    for (const chunk of chunks) {
      // One chunk in the session at a time, as the capture recorded them. A chunk
      // of Telnet negotiation alone reaches no sink, so the wait for it is bounded.
      const heard = new Promise((resolve) => {
        const timer = setTimeout(resolve, NEGOTIATION_WAIT_MS);
        arrived = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      sockets[0].write(chunk);
      await heard;
      if (read !== null) await read;
    }
    // What the last chunk left queued: the fights still being set up.
    for (let waits = 0; waits < 50; waits += 1) await turn();
  } finally {
    session.dispose();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
  const cpu = process.cpuUsage(cpuBefore);
  const total = times.reduce((sum, each) => sum + each, 0);
  const sorted = [...times].sort((a, b) => a - b);
  const { runs, bytes, copyMs, fields } = simulator.counted;
  return [
    {
      name: 'replay, chunks read',
      value: times.length,
      unit: 'chunks',
      note: `${lines} lines, ${pushes} character updates published`
    },
    {
      name: 'replay, reading',
      value: total,
      unit: 'ms',
      note: 'main held, summed over every chunk'
    },
    { name: 'replay, median chunk', value: medianMs(times), unit: 'ms', note: '' },
    {
      name: 'replay, 99th chunk',
      value: percentile(sorted, 0.99),
      unit: 'ms',
      note: ''
    },
    {
      name: 'replay, longest chunk',
      value: longest.ms,
      unit: 'ms',
      note: `the longest one stall: a chunk of ${longest.lines} lines`
    },
    {
      name: 'replay, chunks over 50ms',
      value: times.filter((each) => each >= 50).length,
      unit: 'chunks',
      note: ''
    },
    {
      name: 'replay, process CPU',
      value: (cpu.user + cpu.system) / 1000,
      unit: 'ms',
      note: `the whole replay, ${Math.round(performance.now() - wallBefore)} ms on the clock`
    },
    { name: 'replay, fights sent', value: runs, unit: 'fights', note: 'handed to the simulator' },
    {
      name: 'replay, fight copied',
      value: runs === 0 ? 0 : bytes / runs / 1024,
      unit: 'kB/fight',
      note: `${copyMs.toFixed(0)} ms copying ${(bytes / 1e6).toFixed(1)} MB in all; largest fields in bytes: ${fields}`
    }
  ];
}
