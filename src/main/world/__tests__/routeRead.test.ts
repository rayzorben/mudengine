import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER } from '../../../shared/character';
import type { RoomId } from '../../../shared/world';
import { LapPlanner, readPlanner } from '../LapPlanner';
import type { Weighing } from '../lairWeigh';
import { planRouteRead, type RouteReadAsk } from '../routeRead';
import { worldOf } from './realmFile';

/*
 * A route read that takes long, planned by the route worker's planner: on the
 * worker where the realm has a file, on main where it has none or the worker
 * failed. That it answers as the session's own read does is
 * `session/__tests__/Errands.routeRead.test.ts`.
 */

/** A corridor of `count` rooms on map 1, joined both ways. */
function corridor(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    m: 1,
    r: i + 1,
    n: `Room ${i + 1}`,
    x: {
      ...(i > 0 ? { w: { m: 1, r: i } } : {}),
      ...(i + 1 < count ? { e: { m: 1, r: i + 2 } } : {})
    }
  }));
}

/** A read for a character with nothing on its sheet and no book open: enough for a corridor with no lair. */
const askOf = (from: RoomId, to: RoomId): RouteReadAsk => ({
  from,
  to,
  options: { alternatives: true },
  traveller: { keys: [] },
  purse: { charm: null, wealth: null, banks: [] },
  figures: {
    character: {
      name: null,
      online: [],
      inventory: EMPTY_CHARACTER.inventory,
      progress: { stealthSkill: null },
      vitals: { hp: 100, hpMax: 100 }
    },
    family: null,
    // Read only where a lair is weighed, and the corridor has none.
    weighing: [] as unknown as Weighing,
    came: new Map(),
    sneak: false,
    fights: true,
    roundSeconds: 5,
    stepMs: 1000
  },
  odds: { open: false, mobs: new Map(), lairs: new Map(), latest: new Map() }
});

const roomsOf = (answer: { route: { steps: ReadonlyArray<{ from: RoomId; to: RoomId }> } }) =>
  answer.route.steps.map((step) => `${step.from}>${step.to}`);

describe('a route read from plain data', () => {
  it('plans the walk, from an ask a structured clone carried', () => {
    const world = worldOf(corridor(4));
    const answer = planRouteRead(world, structuredClone(askOf('1/1', '1/4')));
    expect(roomsOf(answer)).toEqual(['1/1>1/2', '1/2>1/3', '1/3>1/4']);
    expect(answer.route.blocked).toBe(false);
    expect(answer.owed).toEqual([]);
    expect(() => structuredClone(answer)).not.toThrow();
  });
});

describe('the planner a long route read is handed to', () => {
  const planners: LapPlanner[] = [];
  const dirs: string[] = [];
  afterEach(() => {
    for (const planner of planners.splice(0)) planner.dispose();
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  /** A worker file holding `body`, removed after the test. */
  const workerOf = (body: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-read-'));
    dirs.push(dir);
    const file = path.join(dir, 'worker.mjs');
    fs.writeFileSync(file, `import { parentPort } from 'node:worker_threads';\n${body}\n`);
    return file;
  };

  it('plans on main where the realm has no file, and on the worker where it has', async () => {
    const world = worldOf(corridor(3));
    // A worker that answers every read with a way of cost 77, so its answer is told from main's.
    const echo = workerOf(
      "parentPort.on('message', (m) => parentPort.postMessage({ id: m.id, kind: 'read', answer: { route: { steps: [], cost: 77, blocked: false }, owed: [{ kind: 'mob', name: m.ask.to, asked: true }] } }));"
    );
    const said: string[] = [];
    const planner = readPlanner(echo, (message) => said.push(message));
    planners.push(planner);
    const onMain = await planner.read(null, world, askOf('1/1', '1/3'));
    expect(roomsOf(onMain.answer)).toEqual(['1/1>1/2', '1/2>1/3']);
    expect(onMain.on).toBe('no-file');
    const fromWorker = await planner.read('a realm file', world, askOf('1/1', '1/3'));
    expect(fromWorker.answer.route.cost).toBe(77);
    expect(fromWorker.on).toBe('worker');
    // The ask crossed: the worker read its destination and said it back.
    expect(fromWorker.answer.owed).toEqual([{ kind: 'mob', name: '1/3', asked: true }]);
    expect(said).toEqual([]);
  });

  it('refuses a read still out at quit, and every read after', async () => {
    const world = worldOf(corridor(3));
    const planner = readPlanner(workerOf("parentPort.on('message', () => {});"), () => undefined);
    const out = planner.read('a realm file', world, askOf('1/1', '1/3'));
    planner.dispose();
    expect(await out).toMatchObject({
      answer: { route: { blocked: true, steps: [] }, owed: [] },
      on: 'closing'
    });
    const after = await planner.read(null, world, askOf('1/1', '1/3'));
    expect(after).toMatchObject({ answer: { route: { blocked: true } }, on: 'closing' });
  });

  it('plans on main once the worker fails, saying once what that costs the route panel', async () => {
    const world = worldOf(corridor(3));
    const dying = workerOf(
      "parentPort.on('message', () => { throw new Error('worker fell over'); });"
    );
    const said: string[] = [];
    const reads = readPlanner(dying, (message) => said.push(message));
    const laps = new LapPlanner(dying, (message) => said.push(message));
    planners.push(reads, laps);
    const first = await reads.read('a realm file', world, askOf('1/1', '1/3'));
    const second = await reads.read('a realm file', world, askOf('1/3', '1/1'));
    expect(roomsOf(first.answer)).toEqual(['1/1>1/2', '1/2>1/3']);
    expect(roomsOf(second.answer)).toEqual(['1/3>1/2', '1/2>1/1']);
    // Both were planned on main and say so: the one out when the worker fell over, and the one after.
    expect([first.on, second.on]).toEqual(['worker-failed', 'worker-failed']);
    expect(said).toHaveLength(1);
    // A planner of lap legs says its own cost, in other words.
    await laps.plan('a realm file', world, {
      traveller: {},
      purse: { charm: null, wealth: null, banks: [] },
      fights: {},
      legs: [['1/1', '1/3']]
    });
    expect(said).toHaveLength(2);
    expect(said[1]).not.toBe(said[0]);
  });
});
