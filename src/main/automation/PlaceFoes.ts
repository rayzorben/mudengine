/**
 * Which monsters in the room the place's armour is chosen against
 * (`PlaceGear`): the ones this character is fighting, would open on, or that
 * attack first. A monster nobody here will fight deals no damage: Cretin wore
 * a phoenix feather against a passive aged titan his own Min Monsters in Room
 * had just left alone (2026-12-25).
 *
 * One counted stays counted while it and the character are in the room. A
 * swap changes what the answer is read from (its `wear` breaks the fight, and
 * its health and mana move a monster row's wait), so asked afresh each line
 * the armour would go on and come off for the same monster.
 */
import type { CharacterState, RoomOccupant } from '../../shared/character';
import { mobKey, roomAddress, type RoomId } from '../../shared/world';

export class PlaceFoes {
  /** The names counted in `room`, by `mobKey`. */
  private counted = new Set<string>();
  private room: RoomId | null = null;

  /** `foes`: the monsters here auto-combat would open on, and those that attack first (`AutoCombat.foes`). */
  constructor(private readonly foes: (state: CharacterState) => readonly RoomOccupant[]) {}

  reset(): void {
    this.counted.clear();
    this.room = null;
  }

  /** The monsters to dress against now; `target` is the fight's, held through its own `*Combat Off*`. */
  here(state: CharacterState, target: string | null): readonly RoomOccupant[] {
    const room = roomAddress(state.room);
    // An unplaced room is no word that the character moved.
    if (room !== null && room !== this.room) {
      this.counted.clear();
      this.room = room;
    }
    const mobs = state.room.occupants.filter((who) => who.kind === 'mob');
    const listed = new Set(mobs.map((who) => mobKey(who.name)));
    for (const name of this.counted) if (!listed.has(name)) this.counted.delete(name);
    for (const name of [target, state.combat.target, ...state.combat.attackers]) {
      if (name !== null && listed.has(mobKey(name))) this.counted.add(mobKey(name));
    }
    const isCounted = (who: RoomOccupant): boolean => this.counted.has(mobKey(who.name));
    // Asked only where a monster is not counted yet: this runs on every line.
    if (!mobs.every(isCounted)) {
      for (const who of this.foes(state)) this.counted.add(mobKey(who.name));
    }
    return mobs.filter(isCounted);
  }
}
