/**
 * Whether a character earns at its usual pace: the exp an hour over the last
 * quarter hour against the weighted average of the six hours of earning before
 * it, the newest counting most (user, 2026-12-25; before that, a half hour
 * against the day's median). Measured on ten characters' exp of 23-25
 * December: a normal quarter hour is 80% of the average or better 19 times in
 * 20, and every one under half was a character that had stopped. A slump
 * counts in the average, so it reads as usual after about four hours; a
 * quarter hour with no exp does not. Judged only where the caller says so
 * (`ExpPaceWatch`).
 */
import { binSpan, historySeries, historyStart, presentWithin, type CombatTally } from './tally';

export const EXP_PACE_KINDS = ['unknown', 'ok', 'slow', 'none'] as const;
export type ExpPaceKind = (typeof EXP_PACE_KINDS)[number];

/**
 * `unknown` is no judgement, never a pace of nothing. `since` is when this
 * kind began; `gainedAt` the minute exp last moved; `windowMs` what `rate`
 * was read over, so the tab can say it without main's tuning.
 */
export type ExpPace =
  | { kind: 'unknown' }
  | {
      kind: Exclude<ExpPaceKind, 'unknown'>;
      rate: number;
      normal: number;
      since: number;
      gainedAt: number;
      windowMs: number;
    };

export const UNKNOWN_PACE: ExpPace = { kind: 'unknown' };

export interface ExpPaceTuning {
  /** The stretch the rate now is read over, and the size of each of the day's slices. */
  windowMs: number;
  /** How far back earning slices are looked for. */
  dayHours: number;
  /** How many hours of them the norm averages, the newest. */
  usualHours: number;
  /** Under this share of the norm is slow. */
  slowShare: number;
  /** No exp for this long is `none`. */
  quietMs: number;
  /** Earning slices the norm needs before it is trusted. */
  historyBins: number;
}

/**
 * The average exp an hour of the newest `usualHours` of earning slices before
 * the window now, each weighing one more than the one before it and by its time
 * in the realm; null below `historyBins`. The window now is left out, so a
 * drop does not lower what it is measured against.
 */
export function normalRate(tally: CombatTally, now: number, tune: ExpPaceTuning): number | null {
  const slices = (hours: number): number =>
    Math.max(1, Math.round((hours * 3_600_000) / tune.windowMs));
  const end = now - tune.windowMs;
  const bins = slices(tune.dayHours);
  const start = historyStart(end, tune.dayHours);
  const earning = historySeries(tally, end, tune.dayHours, bins).flatMap((rate, index) => {
    if (rate === null || rate <= 0) return [];
    const span = binSpan(start, end, bins, index);
    return [{ rate, present: presentWithin(tally, span.start, span.end) }];
  });
  const newest = earning.slice(-slices(tune.usualHours));
  if (newest.length < tune.historyBins) return null;
  let total = 0;
  let weights = 0;
  newest.forEach(({ rate, present }, index) => {
    const weight = (index + 1) * present;
    total += rate * weight;
    weights += weight;
  });
  return total / weights;
}

/**
 * The pace now. `watchedSince` is when the caller began wanting a judgement
 * (nobody at the keyboard, and a loop meant to be earning), or null while it
 * does not. Unknown until the character has been watched and in the realm the
 * whole window, so time offline or played by hand never reads as slow.
 * `none` is read off the newest sample, which keeps the minute its slot began,
 * so it can come on up to `parse.statsSampleMs` early.
 */
export function expPace(
  tally: CombatTally,
  now: number,
  watchedSince: number | null,
  tune: ExpPaceTuning,
  was: ExpPace = UNKNOWN_PACE
): ExpPace {
  if (watchedSince === null || tally.onlineSince === null) return UNKNOWN_PACE;
  if (now - Math.max(watchedSince, tally.onlineSince) < tune.windowMs) return UNKNOWN_PACE;
  const normal = normalRate(tally, now, tune);
  const rate = historySeries(tally, now, tune.windowMs / 3_600_000, 1)[0] ?? null;
  if (normal === null || rate === null) return UNKNOWN_PACE;
  // A usual pace needs earning slices, so a sample is always there; held for the type.
  const last = tally.samples.at(-1);
  if (last === undefined) return UNKNOWN_PACE;
  const kind =
    now - last.at >= tune.quietMs ? 'none' : rate < normal * tune.slowShare ? 'slow' : 'ok';
  const since = was.kind === kind ? was.since : now;
  return { kind, rate, normal, since, gainedAt: last.at, windowMs: tune.windowMs };
}

/** Whether two paces say the same: the watch reads a new one every minute, most of them equal. */
export function samePace(a: ExpPace, b: ExpPace): boolean {
  if (a.kind === 'unknown' || b.kind === 'unknown') return a.kind === b.kind;
  return (
    a.kind === b.kind &&
    a.rate === b.rate &&
    a.normal === b.normal &&
    a.since === b.since &&
    a.gainedAt === b.gainedAt &&
    a.windowMs === b.windowMs
  );
}

/** The rate now as a whole percent of the usual: the pill's tooltip and the alert say the same. */
export function pacePercent(pace: Exclude<ExpPace, { kind: 'unknown' }>): number {
  return Math.round((pace.rate / pace.normal) * 100);
}

/** How far the rate now is under the usual, exp an hour: the figure beside the pill's arrow. */
export function paceShortfall(pace: Exclude<ExpPace, { kind: 'unknown' }>): number {
  return Math.max(0, pace.normal - pace.rate);
}

/** Whether the pace wants a person's eye: the tab's red mark and the alert. */
export function paceBehind(
  pace: ExpPace
): pace is Exclude<ExpPace, { kind: 'unknown' }> & { kind: 'slow' | 'none' } {
  return pace.kind === 'slow' || pace.kind === 'none';
}
