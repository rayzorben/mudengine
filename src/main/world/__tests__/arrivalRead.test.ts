import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setTuning } from '../../app/tuning';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { weighArrival, type ArrivalAsk } from '../arrivalRead';
import { LapPlanner } from '../LapPlanner';
import type { Weighing } from '../lairWeigh';
import { WorldGraph } from '../WorldGraph';

// The verdict's arithmetic is its own tests'; here each monster takes its health over ten rounds.
vi.mock('../../../shared/verdict', () => ({
  weighVerdicts: (entities: ReadonlyArray<{ hp?: number | null }>) =>
    entities.map((entity) => ({
      menace: null,
      dealt: null,
      rounds: entity.hp == null ? null : { value: entity.hp / 10, from: 'bound' },
      cost: entity.hp == null ? null : { value: entity.hp, from: 'bound' }
    }))
}));

function worldOf(
  rooms: Array<Record<string, unknown>>,
  mobs: Array<Record<string, unknown>>
): WorldGraph {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-arrival-'));
  try {
    const file = path.join(dir, 'rooms.jsonl.gz');
    const head = { v: 36, source: 'test', rooms: rooms.length, generatedAt: 'x', mobs };
    const lines = [JSON.stringify(head), ...rooms.map((room) => JSON.stringify(room))];
    fs.writeFileSync(file, zlib.gzipSync(lines.join('\n') + '\n'));
    return WorldGraph.load(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const askOf = (rooms: string[]): ArrivalAsk => ({
  rooms,
  family: null,
  weighing: [] as unknown as Weighing
});

beforeEach(() => setTuning(DEFAULT_INTERNAL.tuning));

describe('a walk’s rooms weighed', () => {
  it('shares a lair’s cap among the monsters it names, at the fill expected up', () => {
    const world = worldOf(
      [
        { m: 1, r: 1, n: 'Graveyard Gate', x: { e: { m: 1, r: 2 } } },
        { m: 1, r: 2, n: 'Graveyard', x: {}, lair: '(Max 2): 790,11,', dl: 1 }
      ],
      [
        { n: 'gravedigger', hp: 130, i: [790], xp: 1500 },
        { n: 'skeleton', hp: 40, i: [11], xp: 55 }
      ]
    );
    const { fillLikely, fillHigh } = DEFAULT_INTERNAL.tuning.arrival;
    const [gate, graveyard] = weighArrival(world, structuredClone(askOf(['1/1', '1/2'])));
    expect(gate).toEqual({ room: '1/1', name: 'Graveyard Gate', monsters: [] });
    expect(graveyard?.name).toBe('Graveyard');
    expect(graveyard?.monsters.map((monster) => monster.name)).toEqual(['gravedigger', 'skeleton']);
    expect(graveyard?.monsters[0]).toMatchObject({
      count: { likely: fillLikely, high: fillHigh },
      rounds: 13,
      cost: 130
    });
  });

  it('answers a room the realm does not have with no monsters', () => {
    const world = worldOf([{ m: 1, r: 1, n: 'Gate', x: {} }], []);
    expect(weighArrival(world, askOf(['9/9']))).toEqual([{ room: '9/9', name: '', monsters: [] }]);
  });
});

describe('the planner a walk’s rooms are handed to', () => {
  const planners: LapPlanner[] = [];
  afterEach(() => {
    for (const planner of planners.splice(0)) planner.dispose();
  });

  it('weighs nothing on main: no file, no answer', async () => {
    const planner = new LapPlanner('no worker file', () => undefined);
    planners.push(planner);
    expect(await planner.arrival(null, askOf(['1/1']))).toBeNull();
  });

  it('answers nothing for a walk still out at quit', async () => {
    const planner = new LapPlanner('no worker file', () => undefined);
    planner.dispose();
    expect(await planner.arrival('a realm file', askOf(['1/1']))).toBeNull();
  });
});
