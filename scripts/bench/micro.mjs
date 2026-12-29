/**
 * The pieces of main's per-line work that the hosted client's profiles showed
 * (2026-12-06, seven characters), each measured alone against a real realm:
 * what one character update asks of the spell table, the worn slots and the
 * router, what a classified line costs, and what the stall recorder costs at
 * the end of each chunk.
 */
import fs from 'node:fs';
import path from 'node:path';

import { measure } from './lib/measure.mjs';

const { WorldGraph } = await import('../../src/main/world/WorldGraph.ts');
const { Classifier } = await import('../../src/main/parse/Classifier.ts');
const { mainThreadProfiler } = await import('../../src/main/app/mainProfiler.ts');
const { worldLeg } = await import('../../src/main/session/navigation.ts');
const { heldWeapon } = await import('../../src/shared/hands.ts');
const { WORN_SLOT } = await import('../../src/shared/items.ts');
const { sameSpell } = await import('../../src/shared/spellcraft.ts');
const { roomId } = await import('../../src/shared/world.ts');

/** The spells a character could have up or configured: the realm's castable ones, spread across the table. */
function sampleSpells(world, count) {
  const all = world.castableSpells();
  const step = Math.max(1, Math.floor(all.length / count));
  return all.filter((_, index) => index % step === 0).slice(0, count);
}

/** A pack as `i` lists one: every slot worn once, and as many carried. */
function pack() {
  const slots = Object.values(WORN_SLOT);
  const worn = slots.map((slot, index) => ({
    name: `worn item ${index}`,
    quantity: 1,
    equipped: true,
    slot
  }));
  const carried = slots.map((_, index) => ({
    name: `carried item ${index}`,
    quantity: 1,
    equipped: false,
    slot: null
  }));
  return [
    ...carried,
    ...worn,
    { name: 'pitchfork', quantity: 1, equipped: true, slot: 'Two handed' }
  ];
}

/** Every line of the text captures, as the classifier is handed one. */
function captureLines(directory, limit) {
  if (!fs.existsSync(directory)) return [];
  const lines = [];
  for (const name of fs.readdirSync(directory).sort()) {
    if (!name.endsWith('.txt')) continue;
    for (const text of fs.readFileSync(path.join(directory, name), 'utf8').split(/\r?\n/)) {
      lines.push({ seq: lines.length + 1, at: 0, text, plain: text, terminator: 'crlf' });
      if (lines.length >= limit) return lines;
    }
  }
  return lines;
}

/** Enough objects and functions on the heap for the profiler's start to cost what it does in a long session. */
function ballast() {
  const rows = [];
  for (let index = 0; index < 1_500_000; index += 1) rows.push({ index, name: `row ${index}` });
  const functions = [];
  for (let index = 0; index < 10_000; index += 1) {
    const made = new Function('x', `return x + ${index};`);
    made(1);
    functions.push(made);
  }
  return { rows, functions };
}

export async function microBenches({ worldFile, capturesDirectory }) {
  const world = WorldGraph.load(worldFile);
  if (world.size === 0) throw new Error(`no realm data at ${worldFile}`);
  const rows = [];

  const spells = sampleSpells(world, 200);
  const names = [
    ...spells.map((spell) => spell.name),
    ...spells.flatMap((spell) => (spell.short ? [spell.short] : [])),
    ...spells.map((spell) => `no ${spell.name}`)
  ];
  rows.push({
    name: 'spell by name',
    value:
      ((await measure({
        work: () => {
          for (const name of names) world.spellNamed(name);
        }
      })) *
        1000) /
      names.length,
    unit: 'us/call',
    note: `WorldGraph.spellNamed over ${names.length} names, a third of them in no table`
  });

  // Eight effects up against six blessings configured, as `Blessings` asks on each character update.
  const up = spells.slice(0, 8).map((spell) => spell.name);
  const configured = spells.slice(4, 10).map((spell) => spell.short ?? spell.name);
  const realm = (name) => world.spellNamed(name);
  rows.push({
    name: 'blessings held',
    value: await measure({
      work: () => {
        // A new book each update is the worst case: every answer is resolved again.
        const book = spells.slice(0, 20).map((spell) => ({ name: spell.name, short: spell.short }));
        for (let update = 0; update < 100; update += 1) {
          for (const wanted of configured)
            for (const held of up) sameSpell(held, wanted, book, realm);
        }
      }
    }),
    unit: 'ms/100',
    note: '100 character updates: 8 effects up matched against 6 configured blessings'
  });

  const items = pack();
  rows.push({
    name: 'weapon in hand',
    value: await measure({
      // The answer is kept by list, so each ask is of a list not asked about before.
      setup: () => Array.from({ length: 10_000 }, () => [...items]),
      work: (packs) => {
        for (const fresh of packs) heldWeapon(fresh);
      }
    }),
    unit: 'ms/10k',
    note: `heldWeapon over a pack of ${items.length}, a new list each time`
  });

  // A short walk, so what is measured is what the first route reads of the realm and not the search.
  const [first] = world.everyRoom();
  const seen = new Set([first]);
  let last = first;
  for (let step = 0; step < 8; step += 1) {
    const next = last.exits
      .map((exit) => world.get(exit.map, exit.room))
      .find((room) => room !== null && room !== undefined && !seen.has(room));
    if (!next) break;
    seen.add(next);
    last = next;
  }
  const traveller = {};
  const route = (graph) =>
    worldLeg(graph, roomId(first.map, first.room), roomId(last.map, last.room), traveller);
  rows.push({
    name: 'first route in a realm',
    value: await measure({
      rounds: 3,
      warm: false,
      setup: () => WorldGraph.load(worldFile),
      work: route
    }),
    unit: 'ms',
    note: 'the first walk planned after the realm loads, with the default places kept out of'
  });
  route(world);
  rows.push({
    name: 'route again',
    value: await measure({ work: () => route(world) }),
    unit: 'ms',
    note: 'the same walk once the realm has been read'
  });

  const lines = captureLines(capturesDirectory, 60_000);
  if (lines.length > 0) {
    rows.push({
      name: 'classify a line',
      value:
        ((await measure({
          rounds: 3,
          work: () => {
            const classifier = new Classifier();
            for (const line of lines) classifier.classify(line);
          }
        })) *
          1000) /
        lines.length,
      unit: 'us/line',
      note: `Classifier.classify over ${lines.length} lines of captures/*.txt`
    });
  }

  const held = ballast();
  const port = mainThreadProfiler();
  await port.start(5000);
  rows.push({
    name: 'stall recorder, chunk end',
    value: await measure({
      rounds: 5,
      work: async () => {
        await port.stop();
        await port.start(5000);
      }
    }),
    unit: 'ms',
    note: `handing back one chunk and sampling the next, ${Math.round(process.memoryUsage().heapUsed / 1e6)} MB on the heap`
  });
  await port.stop();
  // Read after the measurement, so the ballast is on the heap throughout it.
  if (held.rows.length === 0) throw new Error('the ballast was not kept');
  return rows;
}
