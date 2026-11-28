import { describe, expect, it } from 'vitest';

import {
  data,
  character,
  KOBOLDS,
  lap,
  OOZE,
  paced,
  stopped,
  unpaced,
  WARREN_LOOP
} from './fixtures/hunt';
import {
  filterLairs,
  filterLoops,
  gateFacts,
  lairKey,
  lairRows,
  loopFor,
  loopKey,
  loopRows,
  lossShare,
  pricedSet,
  reachOf,
  roomsNeeded,
  roomsOf,
  selectedSpot,
  worstRound,
  type PricedSet
} from '../huntRows';
import type { HuntLoopResult } from '@shared/huntLoop';
import { NO_HUNT_SAVED } from '@shared/huntSaved';
import { buildSheet } from '@shared/huntSheet';

const D = data();
const sheet = buildSheet(D, character(), {});
const FILTER = NO_HUNT_SAVED.filter;

/** One gear set priced: the kobolds at `kobolds` an hour, the ooze too dangerous. */
const set = (kobolds: number, loop: HuntLoopResult = lap(WARREN_LOOP, kobolds * 2)): PricedSet =>
  pricedSet(sheet, {
    lairs: [paced(D, KOBOLDS, kobolds), unpaced(D, OOZE)],
    loops: [loop]
  });

describe('the hunting card rows', () => {
  it('gives each lair what the open set gets and the best any set gets', () => {
    const rows = lairRows(D, [set(1000), set(4000)], 0, reachOf([]));
    expect(rows.map((row) => row.key)).toEqual([lairKey(KOBOLDS.g), lairKey(OOZE.g)]);
    expect(rows[0]).toMatchObject({ exp: 1000, best: 4000, reach: 'open' });
    // A lair that pays nothing is a row all the same, at 0.
    expect(rows[1]).toMatchObject({ exp: 0, best: 0 });
  });

  it('has no rows until the open set is priced', () => {
    expect(lairRows(D, [null, set(4000)], 0, reachOf([]))).toEqual([]);
    expect(loopRows(D, [null], 0, reachOf([]))).toEqual([]);
  });

  it('says a lair cannot be walked to only where main said so', () => {
    const known = reachOf([{ g: OOZE.g, opens: 30 }]);
    expect(known.of(OOZE)).toBe('shut');
    expect(known.opens(OOZE)).toBe(30);
    expect(known.of(KOBOLDS)).toBe('open');
    // Null is the room not being known: nothing is called shut, and nothing open.
    const unknown = reachOf(null);
    expect(unknown.of(OOZE)).toBe('unknown');
    expect(unknown.opens(OOZE)).toBeUndefined();
  });

  it('shuts a loop where any lair on it is shut, since a loop is walked whole', () => {
    const [row] = loopRows(D, [set(1000)], 0, reachOf([{ g: KOBOLDS.g, opens: null }]));
    expect(row).toMatchObject({ key: loopKey('Warren'), reach: 'shut', exp: 2000 });
    expect(row?.lairs).toEqual([KOBOLDS]);
  });

  it('prices a loop a lair stops at nothing', () => {
    const [row] = loopRows(D, [set(1000, stopped(WARREN_LOOP, KOBOLDS))], 0, reachOf([]));
    expect(row?.exp).toBe(0);
  });
});

describe('the filters', () => {
  const rows = (reach = reachOf([])): ReturnType<typeof lairRows> =>
    lairRows(D, [set(5000), set(9000)], 0, reach);

  it('hides what pays nothing, and shows it when asked', () => {
    expect(filterLairs(rows(), FILTER, '', 'active', sheet).map((row) => row.lair)).toEqual([
      KOBOLDS
    ]);
    const all = filterLairs(rows(), { ...FILTER, hideUnsafe: false }, '', 'active', sheet);
    expect(all.map((row) => row.lair)).toEqual([KOBOLDS, OOZE]);
  });

  it('hides a shut lair and never one whose reach is unknown', () => {
    const shut = rows(reachOf([{ g: KOBOLDS.g, opens: 25 }]));
    expect(filterLairs(shut, FILTER, '', 'active', sheet)).toEqual([]);
    expect(filterLairs(rows(reachOf(null)), FILTER, '', 'active', sheet)).toHaveLength(1);
    expect(filterLairs(shut, { ...FILTER, hideGated: false }, '', 'active', sheet)).toHaveLength(1);
  });

  it('holds the least exp an hour against the best set, in thousands', () => {
    expect(filterLairs(rows(), { ...FILTER, min: 9 }, '', 'active', sheet)).toHaveLength(1);
    expect(filterLairs(rows(), { ...FILTER, min: 10 }, '', 'active', sheet)).toEqual([]);
  });

  it('holds resting and hits lost against the open set', () => {
    // The fixture rests 20% of the hour and loses 20 hits a lair.
    expect(filterLairs(rows(), { ...FILTER, maxRest: 19 }, '', 'active', sheet)).toEqual([]);
    expect(filterLairs(rows(), { ...FILTER, maxRest: 20 }, '', 'active', sheet)).toHaveLength(1);
    const loss = (lossShare(rows()[0]!.a, sheet) ?? 0) * 100;
    expect(loss).toBeGreaterThan(0);
    expect(filterLairs(rows(), { ...FILTER, maxLoss: loss - 1 }, '', 'active', sheet)).toEqual([]);
    expect(filterLairs(rows(), { ...FILTER, maxLoss: loss + 1 }, '', 'active', sheet)).toHaveLength(
      1
    );
  });

  it('finds a lair by its name, a monster or a room', () => {
    const open = { ...FILTER, hideUnsafe: false };
    const found = (q: string): string[] =>
      filterLairs(rows(), open, q, 'active', sheet).map((row) => row.lair.name);
    expect(found('warren')).toEqual(['Kobold Warren']);
    expect(found('ROTTING')).toEqual(['Ooze Pit']);
    expect(found('1/11')).toEqual(['Kobold Warren']);
    expect(found('nothing here')).toEqual([]);
  });

  it('sorts lairs as chosen, and loops by what they pay', () => {
    const open = { ...FILTER, hideUnsafe: false };
    const names = (sort: Parameters<typeof filterLairs>[3]): string[] =>
      filterLairs(rows(), open, '', sort, sheet).map((row) => row.lair.name);
    expect(names('active')).toEqual(['Kobold Warren', 'Ooze Pit']);
    expect(names('name')).toEqual(['Kobold Warren', 'Ooze Pit']);
    expect(names('lairs')).toEqual(['Kobold Warren', 'Ooze Pit']);
    const loops = loopRows(D, [set(5000)], 0, reachOf([]));
    expect(filterLoops(loops, FILTER, 'kobold')).toHaveLength(1);
    expect(filterLoops(loops, { ...FILTER, min: 11 }, '')).toEqual([]);
  });
});

describe('a spot and what it needs', () => {
  const sets = [set(5000)];
  const lairs = lairRows(D, sets, 0, reachOf([]));
  const loops = loopRows(D, sets, 0, reachOf([]));

  it('finds the spot a character has open of the kind listed', () => {
    const open = { lair: OOZE.g, loop: 'Warren' };
    expect(selectedSpot({ lairs, loops }, 'lairs', open)?.key).toBe(lairKey(OOZE.g));
    expect(selectedSpot({ lairs, loops }, 'loops', open)?.key).toBe(loopKey('Warren'));
    expect(selectedSpot({ lairs, loops }, 'loops', { lair: null, loop: null })).toBeNull();
  });

  it('starts the loop that covers a lair only where it can be run as worn', () => {
    expect(loopFor(KOBOLDS, loops)?.loop).toBe(WARREN_LOOP);
    expect(loopFor(OOZE, loops)).toBeNull();
    const blocked = loopRows(D, [set(5000, stopped(WARREN_LOOP, KOBOLDS))], 0, reachOf([]));
    expect(loopFor(KOBOLDS, blocked)).toBeNull();
  });

  it('counts the rooms a lap has to hold for the rate', () => {
    // A cycle of 60 s against rooms back after 105 s: two rooms hold the rate.
    expect(roomsNeeded(KOBOLDS, lairs[0]!.a)).toEqual({ rooms: 2, all: false, lap: 120, waits: 0 });
    // Waiting for rooms to refill means every room is needed.
    const waits = paced(D, KOBOLDS, 5000, { roam: 0.2 });
    expect(roomsNeeded(KOBOLDS, waits)).toMatchObject({ rooms: 3, all: true, waits: 0.2 });
    expect(roomsNeeded(OOZE, lairs[1]!.a)).toBeNull();
  });

  it('takes the worst round from the monsters with a real share, times the room', () => {
    expect(worstRound(lairs[0]!.a)).toBe(24);
  });

  it('reads a lair rooms as map and room', () => {
    expect(roomsOf(KOBOLDS)[0]).toEqual({ id: '1/10', map: 1, room: 10 });
  });

  it('says what is behind a level gate, and nothing while reach is unknown', () => {
    expect(gateFacts(D, null)).toBeNull();
    expect(
      gateFacts(D, [
        { g: KOBOLDS.g, opens: 30 },
        { g: OOZE.g, opens: null }
      ])
    ).toEqual({ shut: 2, noWay: 1, next: { level: 30, lairs: [KOBOLDS] } });
    expect(gateFacts(D, [{ g: OOZE.g, opens: null }])?.next).toBeNull();
  });
});
