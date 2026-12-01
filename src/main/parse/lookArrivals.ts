/**
 * Monsters whose arrival was printed while a look into another room was the
 * next thing the server owed an answer to.
 *
 * MajorMUD prints an arrival in the room looked into to the character looking,
 * between the look's echo and its room, and the sentence does not say which
 * room it is about. So the monster is held until the look is answered: one its
 * room lists arrived there, and any other arrived here. The sighting and the
 * hole are in `mudengine-wire` › `parts/room.md` › *A look is not a step*.
 */
import type { RoomOccupant } from '../../shared/character';
import { mobKey } from '../../shared/world';
import type { Expectation } from './expectations';

export class LookArrivals {
  private held: { arrival: RoomOccupant; look: Expectation }[] = [];

  /** An arrival printed with `look` at the head of the queue. */
  hold(arrival: RoomOccupant, look: Expectation): void {
    this.held.push({ arrival, look });
  }

  /**
   * `look` was answered by its room, which listed `listed`: the monsters held
   * for it that arrived here are returned. One listed entry accounts for one
   * arrival, as namesakes are counted.
   */
  answered(look: Expectation, listed: readonly RoomOccupant[]): RoomOccupant[] {
    const there = listed.map((who) => mobKey(who.name));
    return this.take((one) => one === look).filter((arrival) => {
      const at = there.indexOf(mobKey(arrival.name));
      if (at === -1) return true;
      there.splice(at, 1);
      return false;
    });
  }

  /**
   * The monsters held for a look the queue no longer owes a room: it was
   * refused or written off, nothing was looked into, and they arrived here.
   */
  unanswered(owes: (look: Expectation) => boolean): RoomOccupant[] {
    return this.held.length === 0 ? [] : this.take((look) => !owes(look));
  }

  /** The session ended or the character left the realm: nothing held carries over. */
  forget(): void {
    this.held = [];
  }

  private take(which: (look: Expectation) => boolean): RoomOccupant[] {
    const taken = this.held.filter((one) => which(one.look));
    this.held = this.held.filter((one) => !which(one.look));
    return taken.map((one) => one.arrival);
  }
}
