/**
 * The least, most and mean of HP and of mana over a Combat Stats scope, read
 * off the statline.
 *
 * The mean is over time: each figure counts for as long as it stood, so a
 * minute at full health outweighs the three statlines of one round. A range
 * is restarted at a reset (`restartedRange`) where the tally's other figures
 * are subtracted from a baseline, because the least since a reset cannot be
 * worked out from two readings of a running least. Off the realm the clock
 * stops, as the tally's other clocks do.
 *
 * Dependency-free like everything in `shared/`.
 */

/** The two figures the statline carries. Mana is kai for a monk. */
export type Vital = 'hp' | 'mana';
export const VITALS: readonly Vital[] = ['hp', 'mana'];

export interface VitalRange {
  /** Epoch ms the range began: its first reading, or the reset that restarted it. */
  from: number;
  /** The smallest figure read. Below zero for a character on the ground. */
  least: number;
  /** And the largest. */
  most: number;
  /** Each figure times the ms it stood, over the stretches that have ended. */
  area: number;
  /** How long those stretches were. */
  ms: number;
  /** The figure standing now, or the last one read before leaving the realm. */
  last: number;
  /** When `last` began to stand, or null while off the realm or unread. */
  since: number | null;
}

/** Null is a vital not read in this scope: no statline yet, or a class with no mana. */
export type VitalRanges = Record<Vital, VitalRange | null>;

export const NO_VITAL_RANGES: VitalRanges = { hp: null, mana: null };

/** The range with the stretch now running closed at `at`. The same range when none is. */
export function pausedRange(range: VitalRange | null, at: number): VitalRange | null {
  if (range === null || range.since === null) return range;
  const stood = Math.max(0, at - range.since);
  return { ...range, area: range.area + range.last * stood, ms: range.ms + stood, since: null };
}

/**
 * The range after the statline read `value` at `at`. An unknown figure stops
 * the clock and keeps the extremes. The same range when the figure standing
 * is restated, so a statline that changes nothing costs nothing.
 */
export function withReading(
  range: VitalRange | null,
  value: number | null,
  at: number
): VitalRange | null {
  if (value === null) return pausedRange(range, at);
  if (range === null) {
    return { from: at, least: value, most: value, area: 0, ms: 0, last: value, since: at };
  }
  if (range.since !== null && range.last === value) return range;
  return {
    ...(pausedRange(range, at) as VitalRange),
    least: Math.min(range.least, value),
    most: Math.max(range.most, value),
    last: value,
    since: at
  };
}

/**
 * The range started again at `at` from the figure standing. Null where none
 * stands, off the realm or unread: the next statline starts it.
 */
export function restartedRange(range: VitalRange | null, at: number): VitalRange | null {
  if (range === null || range.since === null) return null;
  const { last } = range;
  return { from: at, least: last, most: last, area: 0, ms: 0, last, since: at };
}

/** The mean over the time measured, the stretch still running included. One reading is its own mean. */
export function meanOf(range: VitalRange, now: number): number {
  const open = range.since === null ? 0 : Math.max(0, now - range.since);
  const ms = range.ms + open;
  return ms > 0 ? (range.area + range.last * open) / ms : range.last;
}

/**
 * The range of the scope that began at the reset `resetAt`. A window holds
 * the totals as last pushed and the baseline as pushed at the reset, so until
 * the next line arrives its totals may still carry the range from before:
 * the baseline's restarted range is shown where it began later, and where the
 * reset restarted nothing (off the realm) a range from before it is dropped.
 */
export function rangeSince(
  now: VitalRange | null,
  base: VitalRange | null,
  resetAt: number | null
): VitalRange | null {
  if (base !== null) return now === null || base.from > now.from ? base : now;
  return now !== null && resetAt !== null && now.from < resetAt ? null : now;
}

function isFigure(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isVitalRange(value: unknown): value is VitalRange {
  if (typeof value !== 'object' || value === null) return false;
  const range = value as Partial<VitalRange>;
  const figures = [range.from, range.least, range.most, range.area, range.ms, range.last];
  return figures.every(isFigure) && (range.since === null || isFigure(range.since));
}

/** Parsed, not trusted: ranges read back from disk. */
export function isVitalRanges(value: unknown): value is VitalRanges {
  if (typeof value !== 'object' || value === null) return false;
  const ranges = value as Record<string, unknown>;
  return VITALS.every((vital) => ranges[vital] === null || isVitalRange(ranges[vital]));
}
