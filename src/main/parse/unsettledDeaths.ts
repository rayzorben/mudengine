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
 * The count is about one listing: anything that changes the occupants (a
 * look, an arrival, a named death) starts it again, read off the list's own
 * identity, since every reducer replaces the list it changes.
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
    this.deaths.set(about, count);
    return count < standing.length ? [] : keys;
  }

  /** A new connection. */
  forget(): void {
    this.listed = null;
    this.deaths.clear();
  }
}
