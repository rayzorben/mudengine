import { describe, expect, it } from 'vitest';

import { TimedPassage } from '../TimedPassage';
import { at } from '../../automation/walk/__tests__/walking';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { PassageRoom } from '../../../shared/world';

/** Below the oasis pool on Paradigm: 25 ticks, 11 moves to the well, 1 back up. */
const POOL: PassageRoom = {
  ...{ spell: 512, name: 'holding breath', rooms: 11, ends: true, ticks: 25 },
  ...{ in: 0, out: 1 }
};
const SHARE = DEFAULT_INTERNAL.tuning.walk.regroupSpellShare;

const standing = (over: PassageRoom | null, speed = 1): number | null =>
  new TimedPassage(
    { spellOver: () => over },
    () => undefined,
    () => speed
  ).standMs(at(12, 121));

describe('how long a leader may stand under the spell for the party', () => {
  it('is a share of the ticks past the furthest way out, at the realm speed', () => {
    expect(standing(POOL)).toBe(14 * 3_000 * SHARE);
    expect(standing(POOL, 2)).toBe(7 * 3_000 * SHARE);
  });

  it('is nothing where the spell states no length or the way out takes all of it', () => {
    const { ticks: _ticks, ...unstated } = POOL;
    expect(standing(unstated)).toBe(0);
    expect(standing({ ...POOL, rooms: 25 })).toBe(0);
  });

  it('is null where no passage is', () => {
    expect(standing(null)).toBeNull();
  });
});
