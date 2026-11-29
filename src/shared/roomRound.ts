/**
 * A walk that stands in each of several rooms once, as the navigation engine
 * orders it (`navigation/tour.ts` › `roomRound`): the find's lairs and the
 * ganghouse shops. See `mudengine-automation` › *Errands*.
 */
import type { RoomId } from './world';

/** Rooms each visited once, in walking order, and those no walk reaches. */
export interface RoomRoundOrder {
  /** Every room reached, in the order walked. */
  rooms: RoomId[];
  /** Moves between the rooms of `rooms`, counted on the way between each pair. */
  steps: number;
  /** Rooms no walk from here reaches. */
  unreached: RoomId[];
}
