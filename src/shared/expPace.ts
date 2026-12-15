/**
 * Whether a character earns at its usual pace (user, 2026-12-15): the exp an
 * hour over the last half hour against the median half hour of the last day.
 * Measured on Yang's Omniverse night of 14-15 December: 250k-360k/h for 13
 * hours, the weakest normal half hour 82% of the median, then 25k/h for eight
 * hours in one room after the loop lost its place. Half the median marks the
 * drop 27 minutes in and nothing before it. The norm drops any half hour
 * already under half of the first median, so a long slump does not become the
 * norm. Judged only where the caller says so (`ExpPaceWatch`).
 */
import { median } from './median';
import { historySeries, type CombatTally } from './tally';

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
  /** How far back the norm is read. */
  dayHours: number;
  /** Under this share of the norm is slow; a slice under it of the first median leaves the norm. */
  slowShare: number;
  /** No exp for this long is `none`, sooner than a half-hour rate can fall. */
  quietMs: number;
  /** Earning slices the norm needs before it is trusted. */
  historyBins: number;
}

/** The median earning slice of the day, slices already slow left out; null below `historyBins`. */
export function normalRate(tally: CombatTally, now: number, tune: ExpPaceTuning): number | null {
  const bins = Math.max(1, Math.round((tune.dayHours * 3_600_000) / tune.windowMs));
  const earning = historySeries(tally, now, tune.dayHours, bins).filter(
    (rate): rate is number => rate !== null && rate > 0
  );
  const first = earning.length < tune.historyBins ? null : median(earning);
  if (first === null) return null;
  const kept = earning.filter((rate) => rate >= first * tune.slowShare);
  return kept.length < tune.historyBins ? null : median(kept);
}

/**
 * The pace now. `watched` is the caller's word that a judgement is wanted:
 * nobody at the keyboard, and a loop set up. Unknown too until the character
 * has been in the realm the whole window, so time offline never reads as slow.
 * `none` is read off the newest sample, which keeps the minute its slot began,
 * so it can come on up to `parse.statsSampleMs` early.
 */
export function expPace(
  tally: CombatTally,
  now: number,
  watched: boolean,
  tune: ExpPaceTuning,
  was: ExpPace = UNKNOWN_PACE
): ExpPace {
  if (!watched || tally.onlineSince === null || now - tally.onlineSince < tune.windowMs) {
    return UNKNOWN_PACE;
  }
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

/** Whether the pace wants a person's eye: the tab's red mark and the alert. */
export function paceBehind(
  pace: ExpPace
): pace is Exclude<ExpPace, { kind: 'unknown' }> & { kind: 'slow' | 'none' } {
  return pace.kind === 'slow' || pace.kind === 'none';
}
