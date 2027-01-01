/**
 * A room's own spell on a way, or a timed passage the way in puts on the
 * character: what the route panel, the plan and its refusals read of it.
 */
import type { RoomId, StopperCounter } from './world';

export interface RouteHazard {
  /** The spell's own row, so a reader can ask the realm what stops it. */
  id: number;
  /** The realm's name for it — `river damage`, `swamp poison`. */
  spell: string;
  /** How many rooms on the way cast it. */
  rooms: number;
  /**
   * What one pass is expected to take as a share of the health the route was
   * planned at. Null where the chain reaches no figure — which is not zero:
   * such a room is priced as a discouragement and says so as `unread` — and
   * on `Route.carrying`, whose rooms are priced as if the item were carried.
   */
  share: number | null;
  /** Hit points a tick the realm states it costs, where it states a figure: what makes it a spell that hurts. */
  damage?: number;
  /** Whether the reader is walking it because the chain could not be followed. */
  unread: boolean;
  /** Whether the spell can put a monster in the room. */
  summons: boolean;
  /** Whether it can move the character somewhere the exit table does not name. */
  relocates: boolean;
  /**
   * What would stop it, named, that the pack does not already hold — *carry
   * one of these and this stops happening*. Empty where the realm names
   * nothing, which is most of them, and where the crossing is `brief`.
   */
  needs: Array<{ id: number; name: string; counter?: StopperCounter }>;
  /** So few rooms that nothing is fetched or bought against it (`crossedBriefly`). */
  brief?: true;
  /**
   * Spells that would stop it, named. Recorded and never evaluated
   * (`hazardAvoided`), so this is advice rather than a price.
   */
  needsSpell: string[];
  /**
   * An item in the pack casts a ward that stops what hurts here, and it is not
   * counted as up because the traveller does not use wards by itself
   * (`Traveller.usesWards`). The room is still priced as it stands.
   */
  wardHeld?: true;
  /**
   * Set where this is not a room's own spell but a passage the way *in* puts
   * on the character (todo 104): `rooms` to its furthest way out, `ends` false
   * where the route stops inside, `share` null. See {@link Corridor}.
   * `outlasts` is a walk still under it when it ends, with `rooms` the ones
   * walked: one of `needs` worn, or the character dies there.
   */
  corridor?: { ends: boolean; outlasts?: true; ticks?: number; then?: string };
  /** The first room on the way that casts it, for a refusal to name where (todo 20261105-1440-01). */
  first?: { room: RoomId; name: string };
}
