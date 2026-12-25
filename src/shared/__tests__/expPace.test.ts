import { describe, expect, it } from 'vitest';

import {
  expPace,
  normalRate,
  paceBehind,
  paceShortfall,
  samePace,
  UNKNOWN_PACE,
  type ExpPaceTuning
} from '../expPace';
import { EMPTY_AUTOMATION, readOffScreen } from '../automation';
import { paceNotices } from '../characterNotices';
import { NO_TALLY, type CombatTally, type ExperienceSample } from '../tally';

const MINUTE = 60_000;
const TUNE: ExpPaceTuning = {
  windowMs: 15 * MINUTE,
  dayHours: 24,
  usualHours: 6,
  slowShare: 0.5,
  quietMs: 15 * MINUTE,
  historyBins: 4
};
const START = Date.UTC(2026, 11, 14, 16, 0);

/** Exp gained per minute for each minute from `START`, as cumulative samples. */
function samples(perMinute: readonly number[]): ExperienceSample[] {
  let total = 0;
  const out: ExperienceSample[] = [];
  perMinute.forEach((gain, minute) => {
    if (gain === 0) return;
    total += gain;
    out.push({ at: START + minute * MINUTE, experience: total });
  });
  return out;
}

function tally(perMinute: readonly number[], onlineSince = START): CombatTally {
  return { ...NO_TALLY, samples: samples(perMinute), onlineSince };
}

/** Yang's night in shape: 300k/h (5k a minute) for `steady` minutes, then 25k/h. */
function yang(steady: number, slump: number): number[] {
  const slow = Array.from({ length: slump }, (_, i) => (i % 12 === 0 ? 5_000 : 0));
  return [...new Array<number>(steady).fill(5_000), ...slow];
}

const at = (minute: number): number => START + minute * MINUTE;
const t = (key: string, params?: Record<string, unknown>): string =>
  `${key} ${JSON.stringify(params ?? {})}`;

describe('expPace', () => {
  it('reads a steady loop as its usual pace', () => {
    const pace = expPace(tally(yang(600, 0)), at(600), START, TUNE);
    expect(pace).toMatchObject({ kind: 'ok', normal: 300_000 });
    // The window's edges fall on sample minutes, so one minute's gain can sit outside it.
    expect(paceBehind(pace) || pace.kind === 'unknown' ? 0 : pace.rate).toBeGreaterThanOrEqual(
      280_000
    );
  });

  it('marks the slump slow once the quarter hour falls under half the usual', () => {
    const night = tally(yang(600, 120));
    // 5 minutes in, the quarter hour is still two-thirds steady.
    expect(expPace(night, at(605), START, TUNE).kind).toBe('ok');
    const slow = expPace(night, at(640), START, TUNE);
    expect(slow.kind).toBe('slow');
    expect(paceBehind(slow)).toBe(true);
  });

  it('leaves the quarter hour now out of the usual pace', () => {
    const slow = expPace(tally(yang(600, 15)), at(615), START, TUNE);
    expect(slow).toMatchObject({ kind: 'slow', normal: 300_000 });
    expect(paceBehind(slow) && paceShortfall(slow)).toBeGreaterThan(200_000);
  });

  it('weighs the newest hours most, and forgets what is over six hours old', () => {
    // Three hours at 300k/h, then three at 600k/h, before the quarter hour now.
    const faster = tally([
      ...new Array<number>(180).fill(5_000),
      ...new Array<number>(195).fill(10_000)
    ]);
    // The plain average is 450k; the newer twelve slices hold 222 of the 300 shares.
    expect(normalRate(faster, at(375), TUNE)).toBeCloseTo(522_000, -4);
    const settled = tally([
      ...new Array<number>(180).fill(5_000),
      ...new Array<number>(400).fill(10_000)
    ]);
    expect(normalRate(settled, at(580), TUNE)).toBe(600_000);
  });

  it('counts only hours that earned, so a night parked keeps the usual pace', () => {
    const parked = tally([
      ...new Array<number>(360).fill(5_000),
      ...new Array<number>(480).fill(0)
    ]);
    expect(normalRate(parked, at(840), TUNE)).toBeCloseTo(300_000, -4);
  });

  it('weighs a slice by its time in the realm, so a minute online is not a quarter hour', () => {
    // Online for the last minute of the slice and one kill in it: 1.2M an hour if taken whole.
    const night = tally([
      ...new Array<number>(120).fill(5_000),
      ...new Array<number>(14).fill(0),
      20_000,
      ...new Array<number>(15).fill(5_000)
    ]);
    const away = [{ from: at(120), to: at(134) }];
    const usual = normalRate({ ...night, away }, at(149), TUNE);
    expect(usual).toBeGreaterThan(290_000);
    expect(usual).toBeLessThan(340_000);
  });

  it('marks no exp in fifteen minutes as none', () => {
    const stopped = tally([
      ...new Array<number>(600).fill(5_000),
      ...new Array<number>(20).fill(0)
    ]);
    // The last gain was minute 599: fourteen minutes later what is left of it reads as slow.
    expect(expPace(stopped, at(613), START, TUNE).kind).toBe('slow');
    const none = expPace(stopped, at(614), START, TUNE);
    expect(none).toMatchObject({ kind: 'none', gainedAt: at(599) });
  });

  it('judges nothing the caller does not watch, so hand play is never behind', () => {
    expect(expPace(tally(yang(600, 120)), at(700), null, TUNE)).toBe(UNKNOWN_PACE);
  });

  it('judges nothing until the character has been in the realm the whole quarter hour', () => {
    const night = tally(yang(600, 120), at(690));
    expect(expPace(night, at(700), START, TUNE)).toBe(UNKNOWN_PACE);
    expect(expPace({ ...night, onlineSince: null }, at(700), START, TUNE)).toBe(UNKNOWN_PACE);
  });

  it('judges nothing until it has been watched the whole quarter hour', () => {
    // Soul, 2026-12-25: 45 minutes stopped by the player, then the loop again at full rate.
    const again = tally([
      ...new Array<number>(600).fill(5_000),
      ...new Array<number>(45).fill(0),
      ...new Array<number>(30).fill(5_000)
    ]);
    expect(expPace(again, at(651), at(645), TUNE)).toBe(UNKNOWN_PACE);
    expect(expPace(again, at(661), at(645), TUNE).kind).toBe('ok');
  });

  it('judges nothing under an hour of earning', () => {
    expect(expPace(tally(yang(45, 0)), at(45), START, TUNE)).toBe(UNKNOWN_PACE);
  });

  it('keeps when the kind began across readings', () => {
    const night = tally(yang(600, 120));
    const first = expPace(night, at(640), START, TUNE);
    const again = expPace(night, at(650), START, TUNE, first);
    expect(again).toMatchObject({ kind: 'slow', since: at(640) });
  });
});

describe('paceNotices', () => {
  const night = tally(yang(600, 120));
  const ok = expPace(night, at(600), START, TUNE);
  const slow = expPace(night, at(640), START, TUNE, ok);

  it('says the slump once, as it turns slow', () => {
    expect(paceNotices(ok, slow, at(640), t)).toEqual([
      expect.objectContaining({ event: 'exp-slow', severity: 'warning' })
    ]);
    expect(paceNotices(slow, slow, at(650), t)).toEqual([]);
  });

  it('says nothing for a pace that is unknown or back to usual', () => {
    expect(paceNotices(slow, UNKNOWN_PACE, at(650), t)).toEqual([]);
    expect(paceNotices(slow, ok, at(650), t)).toEqual([]);
  });
});

/* The tab's pill and the alerts read these two for a character the window does not have on screen. */
describe('readOffScreen', () => {
  const night = tally(yang(600, 120));
  const ok = expPace(night, at(600), START, TUNE);
  const slow = expPace(night, at(640), START, TUNE, ok);
  const trace = { ...EMPTY_AUTOMATION, pace: ok };

  it('is so for the first trace, a pace that moved, and anyone leaving the keyboard', () => {
    expect(readOffScreen(null, trace)).toBe(true);
    expect(readOffScreen(trace, { ...trace, pace: slow })).toBe(true);
    expect(readOffScreen(trace, { ...trace, away: true })).toBe(true);
    expect(readOffScreen({ ...trace, pace: UNKNOWN_PACE }, trace)).toBe(true);
  });

  it('is not so for a trace that moved only what the cards draw', () => {
    const sent = [{ at: at(601), command: 'a rat', priority: 'combat' as const }];
    // The same pace read again a minute later is a new object that says the same.
    expect(readOffScreen(trace, { ...trace, sent, pace: { ...ok } })).toBe(false);
    expect(samePace(UNKNOWN_PACE, { kind: 'unknown' })).toBe(true);
  });
});
