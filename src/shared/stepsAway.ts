/**
 * How far a room a search offers is from where the character stands, and how
 * a list says so (the user, 2026-12-06): the fewest moves the navigation
 * engine's sweep counted, for nobody in particular. A door, a key or a level
 * gate is an exit like any other there and a sweep prices nothing, so the
 * walk planned to the room can be longer, or refused; past `EXACT_STEPS` the
 * count is rounded and drawn as about that many.
 *
 * Dependency-free: main counts and orders, the renderer draws.
 */

/** The moves to a room the sweep reached, or `none` where the world database has no way there. */
export type MeasuredSteps = number | 'none';

/** `MeasuredSteps`, or null while the client does not know where the character stands. */
export type StepsAway = MeasuredSteps | null;

export interface Distanced {
  steps: StepsAway;
}

/** A count up to this is said exactly. */
const EXACT_STEPS = 20;
/** A count up to this is rounded to `NEAR_GRAIN`, past it to `FAR_GRAIN`. */
const NEAR_STEPS = 100;
const NEAR_GRAIN = 5;
const FAR_GRAIN = 10;

/** `rows` nearest first, the unreached and the unmeasured last, in the order they came. */
export function nearestFirst<T>(rows: readonly T[], away: (row: T) => StepsAway): T[] {
  const rank = (steps: StepsAway): number =>
    typeof steps === 'number' ? steps : Number.POSITIVE_INFINITY;
  return rows
    .map((row, index) => ({ row, index, rank: rank(away(row)) }))
    .sort((a, b) => (a.rank === b.rank ? a.index - b.index : a.rank < b.rank ? -1 : 1))
    .map((each) => each.row);
}

/** The count a list draws for `steps` moves, and whether it was rounded. */
export function stepsShown(steps: number): { count: number; rounded: boolean } {
  if (steps <= EXACT_STEPS) return { count: steps, rounded: false };
  const grain = steps <= NEAR_STEPS ? NEAR_GRAIN : FAR_GRAIN;
  return { count: Math.round(steps / grain) * grain, rounded: true };
}

/** How near a measured room is, for the colour of its count. */
export type StepsBand = 'here' | 'near' | 'mid' | 'far' | 'none';

export function stepsBand(steps: MeasuredSteps): StepsBand {
  if (steps === 'none') return 'none';
  if (steps === 0) return 'here';
  if (steps <= EXACT_STEPS) return 'near';
  return steps <= NEAR_STEPS ? 'mid' : 'far';
}
