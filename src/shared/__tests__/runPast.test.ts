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
  });

  /* Soul on MajorBBS (2026-12-20): stock prints no stat all, so no swing is
     priced and every room on the way out was fought. One round is the most a
     kill can pay, so a troglodyte is still walked past and a pudding is not. */
  it('prices a fight whose rounds are unknown as one round, the most it could pay', () => {
    expect(fightExpPerHour({ ...spider, rounds: null }, 5)).toBe(90 * 720);
    const troglodyte = { name: 'large troglodyte', exp: 400, rounds: null };
    const pudding = { name: 'black pudding', exp: 1500, rounds: null };
    expect(payingUnder([troglodyte, spider], 420_000, 5)?.map((one) => one.atMost)).toEqual([
      true,
      false
    ]);
    expect(payingUnder([troglodyte, pudding], 420_000, 5)).toBeNull();
  });

  it('walks past a room only where every monster pays under the line', () => {
    expect(payingUnder([spider, spider], 420_000, 5)).toHaveLength(2);
    expect(payingUnder([spider, troll], 420_000, 5)).toBeNull();
    expect(payingUnder([spider, { ...spider, exp: null }], 420_000, 5)).toBeNull();
    expect(payingUnder([], 420_000, 5)).toBeNull();
    expect(payingUnder([spider], 0, 5)).toBeNull();
  });
});
