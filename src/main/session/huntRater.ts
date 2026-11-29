/**
 * How a character is rated at every lair place and loop of its realm, read
 * without waiting: the port the hunting survey (`huntSurvey.ts`) reads the
 * simulator through. `HuntPlans` answers it, from an answer it kept or by
 * starting the ask and saying it is pending.
 */
import type { CharacterState } from '../../shared/character';
import type { HuntData } from '../../shared/huntData';
import type { HuntEvaluated } from '../../shared/huntPlan';
import type { ShelfLap } from '../world/huntLoops';

/**
 * Why no rating can be made: no realm file, a file with no simulator tables,
 * a sheet not read yet, or the ask for this character as it stands failing
 * `tuning.hunting.ratingFailuresMost` times running.
 */
export type HuntUnrated = 'no-world' | 'old-world' | 'sheet-unread' | 'failed';

export type HuntRating =
  | {
      readonly kind: 'rated';
      readonly data: HuntData;
      readonly evaluated: HuntEvaluated;
      /** The shelf's loops as their laps were planned, by which a rated loop is walked. */
      readonly laps: readonly ShelfLap[];
      /** The party as rated, this character first: members rated from a saved sheet, and members with none. */
      readonly rated: readonly string[];
      readonly unrated: readonly string[];
    }
  | { readonly kind: 'pending' }
  | { readonly kind: 'none'; readonly why: HuntUnrated };

export interface HuntRater {
  /** The rating of `state`: the playing character, or the same one with a stat raised or other gear on. */
  rated(state: CharacterState): HuntRating;
}

export const RATING_PENDING: HuntRating = { kind: 'pending' };

/** A session nobody wired a simulator to: a test, or a probe. */
export const NO_HUNT_RATER: HuntRater = { rated: () => ({ kind: 'none', why: 'no-world' }) };
