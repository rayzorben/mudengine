/**
 * Deaths the room could not put a name to, counted until they add up.
 *
 * Paradigm prints `The vampire bat utters a heart-wrenching shriek, and falls
 * dead!` for a room listing `big vampire bat`, `small vampire bat` and `angry
 * vampire bat`, so each sentence is one of several and takes nobody out
 * (`Classifier.asDeathSentence`, `mobs`). A room spell's four sentences for
 * four bats left all four listed, and the next mana storm went into an empty
 * room (Cretin, OCI `2026-12-12_03-15-26_cretin.log`, 04:05:40). As many
 * sentences as there are monsters they could be about is every one of them.
 *
 * The count is about one listing: anything else that changes the occupants
 * (a look, an arrival, a named death) starts it again, read off the list's
 * own identity. A group the count takes out hands the others its list
 * (`settled`).
 */
import type { RoomOccupant } from '../../shared/character';
import { mobKey } from '../../shared/world';

export class UnsettledDeaths {
  private listed: readonly RoomOccupant[] | null = null;
  /** Sentences so far, by the names each could have been about. */
  private readonly deaths = new Map<string, number>();

  /**
   * One of `names` (the room's spellings) died. The keys of every monster
   * answering to them, once the sentences number the monsters; else none.
   */
  among(occupants: readonly RoomOccupant[], names: readonly string[]): string[] {
    if (occupants !== this.listed) this.deaths.clear();
    this.listed = occupants;
    const keys = [...new Set(names.map(mobKey))].sort();
    const standing = occupants.filter((who) => keys.includes(mobKey(who.name)));
    if (standing.length === 0) return [];
    const about = keys.join('|');
    const count = (this.deaths.get(about) ?? 0) + 1;
    if (count < standing.length) {
      this.deaths.set(about, count);
      return [];
    }
    this.deaths.delete(about);
    return keys;
  }

  /**
   * The list `among`'s keys left behind. The other groups' sentences still
   * count on it: Cretin's spirit horde killed four `green tortoise` and four
   * `sandworm`, the tortoises came off at the seventh sentence, and the
   * eighth counted one sandworm of four, so four stayed listed and `spir`
   * went into an empty room (OCI `2026-12-16_02-16-34_cretin.log`, 04:52:30).
   */
  settled(occupants: readonly RoomOccupant[]): void {
    this.listed = occupants;
  }

  /** A new connection. */
  forget(): void {
    this.listed = null;
    this.deaths.clear();
  }
}
