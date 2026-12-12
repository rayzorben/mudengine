import { describe, expect, it } from 'vitest';

import { NO_TALLY, restartedVitals, settleClocks, statsScope, withVitals } from '../tally';
import {
  NO_VITAL_RANGES,
  isVitalRanges,
  meanOf,
  pausedRange,
  rangeSince,
  restartedRange,
  withReading,
  type VitalRange
} from '../vitalRange';

/** 100 for two seconds, 40 for one, then 70 standing since 3,000. */
function fought(): VitalRange {
  const first = withReading(null, 100, 0);
  const hurt = withReading(first, 40, 2_000);
  return withReading(hurt, 70, 3_000) as VitalRange;
}

describe('a vital range', () => {
  it('starts at the first reading, with that figure as all three', () => {
    const range = withReading(null, 100, 500) as VitalRange;
    expect(range).toMatchObject({ from: 500, least: 100, most: 100, last: 100, since: 500 });
    expect(meanOf(range, 500)).toBe(100);
  });

  it('keeps the least and the most, and means each figure over the time it stood', () => {
    const range = fought();
    expect(range.least).toBe(40);
    expect(range.most).toBe(100);
    // 100 for 2s and 40 for 1s, then 70 for the second still running.
    expect(meanOf(range, 3_000)).toBe(80);
    expect(meanOf(range, 4_000)).toBe((100 * 2 + 40 + 70) / 4);
  });

  it('is the same range when the statline restates the figure standing', () => {
    const range = fought();
    expect(withReading(range, 70, 9_000)).toBe(range);
  });

  it('stops its clock on an unknown figure and off the realm, keeping the extremes', () => {
    const paused = pausedRange(fought(), 4_000) as VitalRange;
    expect(paused.since).toBeNull();
    expect(pausedRange(paused, 9_000)).toBe(paused);
    expect(withReading(fought(), null, 4_000)).toEqual(paused);
    // An hour away adds nothing: the mean is still over the four seconds measured.
    expect(meanOf(paused, 3_600_000)).toBe(77.5);
    const back = withReading(paused, 70, 3_600_000) as VitalRange;
    expect(back.since).toBe(3_600_000);
    expect(back.ms).toBe(4_000);
    expect(back.least).toBe(40);
  });

  it('counts a figure below zero as the least', () => {
    expect((withReading(fought(), -5, 4_000) as VitalRange).least).toBe(-5);
  });

  it('starts again from the figure standing, and from nothing where none stands', () => {
    expect(restartedRange(fought(), 5_000)).toEqual({
      from: 5_000,
      least: 70,
      most: 70,
      area: 0,
      ms: 0,
      last: 70,
      since: 5_000
    });
    expect(restartedRange(pausedRange(fought(), 4_000), 5_000)).toBeNull();
    expect(restartedRange(null, 5_000)).toBeNull();
  });

  it('shows the range of the scope: the later of two, and none from before a reset that restarted nothing', () => {
    const old = fought();
    const restarted = restartedRange(old, 5_000);
    expect(rangeSince(old, restarted, 5_000)).toBe(restarted);
    expect(rangeSince(restarted, restarted, 5_000)).toBe(restarted);
    expect(rangeSince(null, restarted, 5_000)).toBe(restarted);
    // A reset made off the realm restarts nothing, and the range from before it is not this scope's.
    expect(rangeSince(old, null, 5_000)).toBeNull();
    const back = withReading(null, 90, 6_000);
    expect(rangeSince(back, null, 5_000)).toBe(back);
    expect(rangeSince(old, null, null)).toBe(old);
  });

  it('refuses ranges another hand has bent', () => {
    expect(isVitalRanges(NO_VITAL_RANGES)).toBe(true);
    expect(isVitalRanges({ hp: fought(), mana: null })).toBe(true);
    expect(isVitalRanges({ hp: null })).toBe(false);
    expect(isVitalRanges({ hp: { ...fought(), least: 'low' }, mana: null })).toBe(false);
    expect(isVitalRanges(undefined)).toBe(false);
  });
});

describe('the ranges in the tally', () => {
  const read = (hp: number, mana: number | null) => ({ hp, mana });

  it('reads HP and mana apart, and leaves a class with no mana without a range', () => {
    const tally = withVitals(withVitals(NO_TALLY, read(100, null), 0), read(60, null), 1_000);
    expect(tally.vitals.hp).toMatchObject({ least: 60, most: 100 });
    expect(tally.vitals.mana).toBeNull();
    expect(withVitals(tally, read(60, null), 2_000)).toBe(tally);
  });

  it('stops the clocks when the socket closes', () => {
    const tally = withVitals(NO_TALLY, read(100, 50), 0);
    const settled = settleClocks(tally, 2_000);
    expect(settled.vitals.hp?.since).toBeNull();
    expect(settled.vitals.mana?.ms).toBe(2_000);
    expect(settleClocks(settled, 9_000)).toBe(settled);
  });

  it('starts both again at a reset, and shows the restarted range over older totals', () => {
    const before = withVitals(withVitals(NO_TALLY, read(100, 50), 0), read(20, 5), 1_000);
    const reset = restartedVitals({ ...before, since: 0, at: 1_000 }, 2_000);
    expect(reset.vitals.hp).toMatchObject({ from: 2_000, least: 20, most: 20 });
    expect(reset.vitals.mana).toMatchObject({ from: 2_000, least: 5, most: 5 });
    // A window still holding the totals from before the reset draws the baseline's range.
    const stale = { ...before, since: 0, at: 1_000 };
    expect(statsScope(stale, reset).vitals.hp?.least).toBe(20);
    // And the totals' own once they have moved past it.
    const after = withVitals(reset, read(90, 5), 3_000);
    expect(statsScope(after, reset).vitals.hp).toMatchObject({ least: 20, most: 90 });
    expect(restartedVitals(NO_TALLY, 2_000)).toBe(NO_TALLY);
  });

  it('shows no range from before a reset made off the realm, until the statline reads again', () => {
    const hunted = withVitals(withVitals(NO_TALLY, read(245, 50), 0), read(12, 5), 1_000);
    const away = settleClocks({ ...hunted, since: 0, at: 1_000 }, 2_000);
    const reset = restartedVitals(away, 3_000);
    expect(reset.at).toBe(3_000);
    expect(reset.vitals).toEqual({ hp: null, mana: null });
    // The window still holds the totals from before the reset.
    expect(statsScope(away, reset).vitals).toEqual({ hp: null, mana: null });
    const back = withVitals(reset, read(200, 40), 4_000);
    expect(statsScope(back, reset).vitals.hp).toMatchObject({ least: 200, most: 200 });
  });
});
