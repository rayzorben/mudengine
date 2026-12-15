import { describe, expect, it } from 'vitest';

import {
  expPace,
  normalRate,
  paceBehind,
  samePace,
  UNKNOWN_PACE,
  type ExpPaceTuning
} from '../expPace';
import { EMPTY_AUTOMATION, readOffScreen } from '../automation';
import { paceNotices } from '../characterNotices';
import { NO_TALLY, type CombatTally, type ExperienceSample } from '../tally';

const MINUTE = 60_000;
const TUNE: ExpPaceTuning = {
  windowMs: 30 * MINUTE,
  dayHours: 24,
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
    const pace = expPace(tally(yang(600, 0)), at(600), true, TUNE);
    expect(pace).toMatchObject({ kind: 'ok', normal: 300_000 });
    // The window's edges fall on sample minutes, so one minute's gain can sit outside it.
    expect(paceBehind(pace) || pace.kind === 'unknown' ? 0 : pace.rate).toBeGreaterThan(280_000);
  });

  it('marks the slump slow once the half hour falls under half the usual', () => {
    const night = tally(yang(600, 120));
    // 10 minutes in, the half hour is still two-thirds steady.
    expect(expPace(night, at(610), true, TUNE).kind).toBe('ok');
    const slow = expPace(night, at(640), true, TUNE);
    expect(slow.kind).toBe('slow');
    expect(paceBehind(slow)).toBe(true);
  });

  it('keeps the slump out of the usual pace', () => {
    // Eight hours at a tenth, after ten at the usual pace: still 300k.
    expect(normalRate(tally(yang(600, 480)), at(1080), TUNE)).toBe(300_000);
  });

  it('marks no exp in fifteen minutes as none', () => {
    const stopped = tally([
      ...new Array<number>(600).fill(5_000),
      ...new Array<number>(20).fill(0)
    ]);
    // The last gain was minute 599: fourteen minutes later it is still ok.
    expect(expPace(stopped, at(613), true, TUNE).kind).toBe('ok');
    const none = expPace(stopped, at(614), true, TUNE);
    expect(none).toMatchObject({ kind: 'none', gainedAt: at(599) });
  });

  it('judges nothing the caller does not watch, so hand play is never behind', () => {
    expect(expPace(tally(yang(600, 120)), at(700), false, TUNE)).toBe(UNKNOWN_PACE);
  });

  it('judges nothing until the character has been in the realm the whole half hour', () => {
    const night = tally(yang(600, 120), at(690));
    expect(expPace(night, at(700), true, TUNE)).toBe(UNKNOWN_PACE);
    expect(expPace({ ...night, onlineSince: null }, at(700), true, TUNE)).toBe(UNKNOWN_PACE);
  });

  it('judges nothing under two hours of earning', () => {
    expect(expPace(tally(yang(90, 60)), at(150), true, TUNE)).toBe(UNKNOWN_PACE);
  });

  it('keeps when the kind began across readings', () => {
    const night = tally(yang(600, 120));
    const first = expPace(night, at(640), true, TUNE);
    const again = expPace(night, at(650), true, TUNE, first);
    expect(again).toMatchObject({ kind: 'slow', since: at(640) });
  });
});

describe('paceNotices', () => {
  const night = tally(yang(600, 120));
  const ok = expPace(night, at(600), true, TUNE);
  const slow = expPace(night, at(640), true, TUNE, ok);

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
  const ok = expPace(night, at(600), true, TUNE);
  const slow = expPace(night, at(640), true, TUNE, ok);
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
