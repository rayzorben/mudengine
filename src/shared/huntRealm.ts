/**
 * What the hunting planner's card needs once for a character (`IpcApi.huntRealm`):
 * the simulator's data for its realm, the lair places it cannot walk to now,
 * the character as the simulator reads it off the session, and the saved
 * characters.
 */
import type { HuntCharacter, HuntGear } from './huntCharacter';
import type { HuntData } from './huntData';
import type { HuntFound } from './huntFacts';
import { NO_HUNT_SAVED, type HuntSaved } from './huntSaved';

/** A lair place the playing character cannot walk to now. */
export interface HuntUnreached {
  /** The lair's id (`HuntLair.g`). */
  readonly g: string;
  /** The least level whose doors let it in; null where no level does, which is no way in. */
  readonly opens: number | null;
}

/** The playing character as the simulator reads it off the session. */
export interface HuntSelf {
  readonly name: string;
  readonly char: HuntCharacter;
  readonly gear: HuntGear;
  /** What was read off the sheet, and the worn item names the data does not hold. */
  readonly found: readonly HuntFound[];
  readonly missing: readonly string[];
}

export interface HuntRealm {
  /** The simulator's data; null where the character has no realm file, or the file has no tables. */
  readonly data: HuntData | null;
  /**
   * The loops' laps are still being planned: `data.loops` is empty and every
   * lair's `lw` is 0. A later ask answers with them.
   */
  readonly planning: boolean;
  /** The lair places the character cannot walk to now; null while the room it stands in is not known. */
  readonly unreached: readonly HuntUnreached[] | null;
  /**
   * The loops whose planned lap crosses a room the character cannot walk to
   * now (`lapInReach`), by name; null while the room it stands in is not known.
   */
  readonly loopsShut: readonly string[] | null;
  /** Null until a sheet has given the character's name, level, class and six stats. */
  readonly self: HuntSelf | null;
  readonly saved: HuntSaved;
}

/** The answer for a character with no realm data to plan over. */
export const NO_HUNT_REALM: HuntRealm = {
  data: null,
  planning: false,
  unreached: null,
  loopsShut: null,
  self: null,
  saved: NO_HUNT_SAVED
};
