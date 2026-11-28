import { describe, expect, it } from 'vitest';

import { WARREN_LOOP } from './fixtures/hunt';
import {
  changeCount,
  findNeeds,
  NeedsDropped,
  reverted,
  seedLairs,
  unitsChanged,
  type NeedsAsks
} from '../huntNeeds';
import type { HuntGear } from '@shared/huntCharacter';
import { HUNT_PLAN_LIMITS, type HuntScored } from '@shared/huntPlan';

const WORN: HuntGear = { head: 10, weapon: 20 };
const SPOT = { lair: '1-10-12' };

/** Main's scoring, as a rule over the gear: what each worn item adds to the figure. */
function asks(
  found: HuntGear | null,
  worth: (gear: HuntGear) => number,
  over: Partial<NeedsAsks> = {}
): NeedsAsks & { scored: HuntGear[][] } {
  const scored: HuntGear[][] = [];
  return {
    scored,
    search: () => Promise.resolve(found),
    score: (_spot, gears) => {
      scored.push([...gears]);
      return Promise.resolve(
        gears.map((gear): HuntScored => ({ exp: worth(gear), reason: '', at: null }))
      );
    },
    stale: () => false,
    ...over
  };
}

describe('the slots a gear change touches', () => {
  it('takes a weapon with its off-hand, and a pair of rings, as one change', () => {
    const units = unitsChanged(
      { weapon: 20, offhand: 5, finger1: 1, finger2: 2, head: 10 },
      { weapon: 21, offhand: 0, finger1: 3, finger2: 4, head: 11 }
    );
    expect(units).toEqual([['head'], ['finger1', 'finger2'], ['offhand', 'weapon']]);
  });

  it('reads an empty slot and a missing one as the same', () => {
    expect(unitsChanged({ head: 0 }, {})).toEqual([]);
  });

  it('puts a unit back to what was worn', () => {
    expect(reverted({ head: 11, feet: 7 }, WORN, [['head']])).toEqual({ head: 10, feet: 7 });
    expect(reverted({ feet: 7 }, WORN, [['feet']])).toEqual({ feet: 0 });
  });

  it('seeds a loop with its lairs of most rooms and the one that stops it', () => {
    const loop = { ...WARREN_LOOP, groups: { a: 1, b: 9, c: 4, d: 2 } };
    expect(seedLairs(loop, null)).toEqual(['b', 'c']);
    expect(seedLairs(loop, 'a')).toEqual(['b', 'c', 'a']);
    expect(seedLairs(loop, 'b')).toEqual(['b', 'c']);
  });
});

describe('what a spot needs past what is worn', () => {
  it('needs nothing where no gear found does better', async () => {
    const needs = await findNeeds(
      asks(null, () => 1000),
      SPOT,
      [SPOT.lair],
      WORN,
      true
    );
    expect(needs.changes).toEqual([]);
    expect(needs).toMatchObject({ exp: 1000, gear: WORN });
    expect(changeCount(needs)).toBe(0);
  });

  it('needs nothing where the best found is within a fiftieth', async () => {
    const better = asks({ ...WORN, head: 11 }, (gear) => (gear.head === 11 ? 1010 : 1000));
    expect((await findNeeds(better, SPOT, [SPOT.lair], WORN, true)).changes).toEqual([]);
  });

  it('keeps the change the figure needs and puts the rest back', async () => {
    // The search changed three slots; only the helm is worth anything.
    const found: HuntGear = { head: 11, weapon: 20, feet: 7, neck: 8 };
    const worth = (gear: HuntGear): number => 1000 + (gear.head === 11 ? 1000 : 0);
    const needs = await findNeeds(asks(found, worth), SPOT, [SPOT.lair], WORN, true);
    expect(needs.changes).toEqual([{ slots: ['head'], worth: 1000 }]);
    expect(needs.gear).toEqual({ head: 11, weapon: 20, feet: 0, neck: 0 });
    expect(needs).toMatchObject({ exp: 2000, base: { exp: 1000 } });
    expect(changeCount(needs)).toBe(1);
  });

  it('keeps every change that is worth keeping, the one worth most first', async () => {
    const found: HuntGear = { head: 11, weapon: 20, feet: 7 };
    const worth = (gear: HuntGear): number =>
      1000 + (gear.head === 11 ? 300 : 0) + (gear.feet === 7 ? 900 : 0);
    const needs = await findNeeds(asks(found, worth), SPOT, [SPOT.lair], WORN, true);
    expect(needs.changes.map((change) => change.slots)).toEqual([['feet'], ['head']]);
    expect(needs.exp).toBe(2200);
  });

  it('asks main to price no more gear sets at once than it takes', async () => {
    // Every slot changed: sixteen units to put back one at a time, which fills one ask.
    const all = [
      'head',
      'ears',
      'eyes',
      'face',
      'neck',
      'back',
      'torso',
      'arms',
      'hands',
      'waist',
      'legs',
      'feet',
      'worn'
    ] as const;
    const found = Object.fromEntries([
      ...all.map((slot, at) => [slot, 100 + at]),
      ['wrist1', 201],
      ['finger1', 202],
      ['weapon', 203],
      ['wrist2', 204],
      ['finger2', 205],
      ['offhand', 206]
    ]) as HuntGear;
    const worth = (gear: HuntGear): number =>
      Object.values(gear).filter((n) => n !== undefined && n >= 100).length * 100;
    const asked = asks(found, worth);
    const needs = await findNeeds(asked, SPOT, [SPOT.lair], {}, true);
    expect(asked.scored.every((gears) => gears.length <= HUNT_PLAN_LIMITS.gears)).toBe(true);
    // The positive control: the largest ask was as large as main takes.
    expect(Math.max(...asked.scored.map((gears) => gears.length))).toBe(HUNT_PLAN_LIMITS.gears);
    expect(changeCount(needs)).toBe(19);
  });

  it('stops where the answer is no longer wanted, or main dropped the ask', async () => {
    const stale = asks({ head: 11 }, () => 1, { stale: () => true });
    await expect(findNeeds(stale, SPOT, [SPOT.lair], WORN, true)).rejects.toBeInstanceOf(
      NeedsDropped
    );
    const dropped = asks({ head: 11 }, () => 1, { score: () => Promise.resolve(null) });
    await expect(findNeeds(dropped, SPOT, [SPOT.lair], WORN, true)).rejects.toBeInstanceOf(
      NeedsDropped
    );
  });

  it('searches one lair at a time', async () => {
    let running = 0;
    let most = 0;
    const one = asks(null, () => 1, {
      search: async () => {
        running += 1;
        most = Math.max(most, running);
        await Promise.resolve();
        running -= 1;
        return null;
      }
    });
    await findNeeds(one, { loop: 'Warren' }, ['a', 'b', 'c'], WORN, true);
    expect(most).toBe(1);
  });
});
