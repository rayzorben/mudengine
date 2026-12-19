import { describe, expect, it } from 'vitest';
import { fightExpPerHour, payingUnder } from '../runPast';

/* Soul's line (2026-12-18): the lobsters pay about 420k exp an hour, so a
   forest spider on the way out is walked past and a boss is not. Rounds are
   MajorMUD's 5 seconds. */
describe('what a room on a leg is worth stopping for', () => {
  const spider = { name: 'forest spider', exp: 90, rounds: 2 };
  const troll = { name: 'giant two-headed troll', exp: 60_000, rounds: 12 };

  it('prices a fight by whole rounds', () => {
    expect(fightExpPerHour(spider, 5)).toBe((90 * 3600) / 10);
    expect(fightExpPerHour({ ...spider, rounds: 1.2 }, 5)).toBe((90 * 3600) / 10);
    expect(fightExpPerHour({ ...spider, exp: null }, 5)).toBeNull();
    expect(fightExpPerHour({ ...spider, rounds: null }, 5)).toBeNull();
  });

  it('walks past a room only where every monster pays under the line', () => {
    expect(payingUnder([spider, spider], 420_000, 5)).toHaveLength(2);
    expect(payingUnder([spider, troll], 420_000, 5)).toBeNull();
    expect(payingUnder([spider, { ...spider, rounds: null }], 420_000, 5)).toBeNull();
    expect(payingUnder([], 420_000, 5)).toBeNull();
    expect(payingUnder([spider], 0, 5)).toBeNull();
  });
});
