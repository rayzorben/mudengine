import { describe, expect, it } from 'vitest';

import type { ActiveBuff } from '../character';
import { healingToCome, overTimeHealing } from '../healOverTime';
import { healsOverTime } from '../spellcraft';
import type { WorldSpell } from '../world';

/*
 * GreaterMUD and Paradigm's spell 349 as the world database has it: Heal (18)
 * at the spell's own roll, 2-4, +1 low per 20 levels and +1 high per 10 to
 * level 50; 12 effect ticks, +1 per 4 levels; 12 mana.
 */
const REGENERATION: WorldSpell = {
  id: 349,
  name: 'regeneration',
  short: 'rgen',
  mana: 12,
  power: [2, 4],
  cap: 50,
  minGrowth: [20, 1],
  maxGrowth: [10, 1],
  duration: 12,
  durationGrowth: [4, 1],
  abilities: [
    [18, 0],
    [120, 822],
    [115, 823],
    [122, 1012]
  ]
};
const MEND: WorldSpell = {
  id: 27,
  name: 'mend',
  short: 'mend',
  mana: 4,
  power: [3, 12],
  abilities: [
    [18, 0],
    [108, 0]
  ]
};
const DAMNATION: WorldSpell = {
  id: 9,
  name: 'damnation',
  short: 'damn',
  duration: 10,
  abilities: [[18, -5]]
};
const realm = (name: string): WorldSpell | null =>
  [REGENERATION, MEND].find((spell) => spell.name === name || spell.short === name) ?? null;

const own = (over: Partial<ActiveBuff> = {}): ActiveBuff => ({
  spell: 'regeneration',
  by: null,
  appliedAt: 0,
  ...over
});

describe('a heal over time', () => {
  it('is a heal that lasts, and neither an instant heal nor a wound over time', () => {
    expect(healsOverTime(REGENERATION)).toBe(true);
    expect(healsOverTime(MEND)).toBe(false);
    expect(healsOverTime(DAMNATION)).toBe(false);
  });

  it('mends its least roll on every effect tick it lasts', () => {
    // Level 20: 3-6 a tick, 17 ticks of 3 s.
    expect(overTimeHealing(REGENERATION, 20, 1)).toEqual({ healed: 51, lastsSeconds: 51 });
    // Level 40: 4-8 a tick, 22 ticks.
    expect(overTimeHealing(REGENERATION, 40, 1)).toEqual({ healed: 88, lastsSeconds: 66 });
    expect(overTimeHealing(MEND, 20, 1)).toBeNull();
  });
});

describe('what a heal over time already up will mend', () => {
  const comingFrom = (buffs: ActiveBuff[], over: { now?: number; level?: number | null } = {}) =>
    healingToCome({
      buffs,
      realm,
      level: over.level === undefined ? 20 : over.level,
      speed: 1,
      now: over.now ?? 10_000,
      withinSeconds: 5
    });
  const coming = (...args: Parameters<typeof comingFrom>): number => comingFrom(...args).points;

  it('counts the ticks of this character own cast inside the window', () => {
    // One 3 s tick in a 5 s round, at 3.
    expect(coming([own()])).toBe(3);
  });

  it('names only the buffs it counted', () => {
    const theirs = own({ by: 'Jeremna', appliedAt: 1 });
    const mine = own({ appliedAt: 2 });
    expect(comingFrom([theirs, mine]).from).toEqual([mine]);
    expect(comingFrom([theirs]).from).toEqual([]);
  });

  it('counts only the time it has left', () => {
    // 51 s from a cast at 0: 2 s left at 49 s holds no whole tick.
    expect(coming([own()], { now: 49_000 })).toBe(0);
    expect(coming([own({ expiresAt: 13_000 })])).toBe(3);
    expect(coming([own({ expiresAt: 12_000 })])).toBe(0);
  });

  it('counts nothing it cannot be sure of', () => {
    expect(coming([own({ by: 'Jeremna' })])).toBe(0);
    expect(coming([own({ candidates: ['way of the troll'] })])).toBe(0);
    expect(coming([own({ spell: 'mend' })])).toBe(0);
    expect(coming([own({ spell: 'unknown spell' })])).toBe(0);
    expect(coming([own()], { level: null })).toBe(0);
  });
});
