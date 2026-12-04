import { describe, expect, it } from 'vitest';

import { OncePerLevel } from '../OncePerLevel';
import {
  levelUnpriced,
  pricedLevelsPaid,
  type ExperienceProgress,
  type ExperienceTable
} from '../../../shared/experience';

/* rayzor, 2026-11-27: `Exp: 86145857 Level: 28 Exp needed for next level: 0 (86141218)`. */
const onlyNext: ExperienceTable = {
  rows: [{ level: 29, experience: 86_141_218, source: 'realm' }]
};
const withAfter: ExperienceTable = {
  rows: [...onlyNext.rows, { level: 30, experience: 99_062_400, source: 'realm' }]
};
const at = (exp: number, expNeeded: number | null, expTable: ExperienceTable | null) =>
  ({ level: 28, exp, expNeeded, expTable }) satisfies ExperienceProgress;

describe('the exp table owed once the next level is paid for', () => {
  const paidLevels = () => new OncePerLevel(pricedLevelsPaid);

  it('is not owed while the next level still needs exp', () => {
    expect(paidLevels().owes(at(85_408_757, 732_461, onlyNext))).toBe(false);
  });

  it('is owed once, when exp passes the only level the table prices', () => {
    const paid = paidLevels();
    expect(paid.owes(at(86_145_857, 0, onlyNext))).toBe(true);
    expect(paid.owes(at(86_180_057, 0, onlyNext))).toBe(false);
  });

  it('is owed with no table at all once exp says nothing is needed', () => {
    expect(paidLevels().owes(at(86_145_857, 0, null))).toBe(true);
  });

  it('is not owed while the table prices the level after', () => {
    expect(paidLevels().owes(at(86_145_857, 0, withAfter))).toBe(false);
  });

  it('is not owed before exp and level are known', () => {
    const paid = paidLevels();
    expect(paid.owes({ level: null, exp: 86_145_857, expNeeded: 0, expTable: null })).toBe(false);
    expect(paid.owes({ level: 28, exp: null, expNeeded: 0, expTable: null })).toBe(false);
  });

  it('is owed again at the next level, and again after a reset', () => {
    const paid = paidLevels();
    expect(paid.owes(at(86_145_857, 0, onlyNext))).toBe(true);
    expect(paid.owes({ ...at(99_100_000, 0, withAfter), level: 29 })).toBe(true);
    paid.reset();
    expect(paid.owes({ ...at(99_100_000, 0, withAfter), level: 29 })).toBe(true);
  });
});

/*
 * festus, OCI `2026-12-04_02-20-20_festus.log`:
 * `Exp: 4743979332 Level: 59 Exp needed for next level: 236533881 (4980513213)`.
 * Row 59 is from its last `? exp`, `2026-12-02_04-48-59_festus.log`.
 */
describe('the exp table owed while the level held has no row', () => {
  const next: ExperienceTable = {
    rows: [{ level: 60, experience: 4_980_513_213, source: 'realm' }]
  };
  const own: ExperienceTable = {
    rows: [{ level: 59, experience: 4_527_739_285, source: 'realm' }, ...next.rows]
  };
  const held = (level: number | null, expTable: ExperienceTable | null) =>
    ({ level, exp: 4_743_979_332, expNeeded: 236_533_881, expTable }) satisfies ExperienceProgress;
  const unpricedLevel = () => new OncePerLevel(levelUnpriced);

  it('is owed once, when the table prices only the level above', () => {
    const unpriced = unpricedLevel();
    expect(unpriced.owes(held(59, next))).toBe(true);
    expect(unpriced.owes(held(59, next))).toBe(false);
  });

  it('is owed with no table at all', () => {
    expect(unpricedLevel().owes(held(59, null))).toBe(true);
  });

  it('is not owed while the table holds the row for the level held', () => {
    expect(unpricedLevel().owes(held(59, own))).toBe(false);
  });

  it('is not owed at level 1, which begins at 0, or before the level is known', () => {
    const unpriced = unpricedLevel();
    expect(unpriced.owes(held(1, null))).toBe(false);
    expect(unpriced.owes(held(null, null))).toBe(false);
  });

  it('is owed again at a level the table does not hold, and again after a reset', () => {
    const unpriced = unpricedLevel();
    expect(unpriced.owes(held(59, next))).toBe(true);
    expect(unpriced.owes(held(60, next))).toBe(false);
    expect(unpriced.owes(held(61, next))).toBe(true);
    unpriced.reset();
    expect(unpriced.owes(held(61, next))).toBe(true);
  });
});
