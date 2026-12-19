/**
 * The monsters of a fight that a command other than an attack ended: a heal,
 * a blessing, an instant spell. The server's `*Combat Off*` stops this character's
 * attack and nothing else, so they are still swinging, but the tracker empties
 * the fight on the Off and only a `*Combat Engaged*` takes the attackers back
 * (`parse/leftOff.ts`). Until one does, `AutoCombat` hits these back as it
 * would anything on `combat.attackers`; without them the attack after a heal
 * was weighed as opening a new fight, refused on the odds (festus, todo 20).
 * A kill's Off leaves the other attackers swinging the same way. See
 * `mudengine-automation` › `parts/combat.md` › *A fight a cast broke is hit
 * back, not opened*.
 */
import {
  sameVisit,
  type CharacterState,
  type Room,
  type RoomOccupant
} from '../../shared/character';
import { mobKey } from '../../shared/world';

type Visit = Pick<Room, 'name' | 'arrival'>;

interface Fight {
  /** The target and attackers, as the state before the Off held them. */
  names: readonly string[];
  room: Visit;
}

export class BrokenFight {
  /** The fight the last `*Combat Off*` ended, not yet known to be broken. */
  private ended: Fight | null = null;
  private owed: Fight | null = null;
  /** The target's name, one of which left the room since the last Off, as a kill takes it out. */
  private fell: { key: string; room: Visit } | null = null;

  /** `swingsFirst`: whether a monster the room lists attacks on sight. */
  constructor(
    private readonly swingsFirst: (who: RoomOccupant, state: CharacterState) => boolean
  ) {}

  /**
   * A `*Combat Off*`; `before` is the state ahead of it, which still holds the fight.
   * Behind the target's death the server ends this character's attack and the
   * other attackers go on swinging (Cretin's severed heads, Zombie Pen, OCI
   * 2026-12-19), so they are owed their attack at once.
   */
  off(before: CharacterState | null): void {
    const fell = this.fell;
    this.fell = null;
    if (before === null) {
      this.ended = null;
      return;
    }
    const { target, attackers } = before.combat;
    const names = target === null ? attackers : [target, ...attackers];
    const room = { name: before.room.name, arrival: before.room.arrival };
    this.ended = names.length === 0 ? null : { names, room };
    if (fell === null || !sameVisit(before.room, fell.room)) return;
    // The tracker keeps one attacker to a name, so the dead target's name may
    // have been its blows alone: a namesake left is owed only if it attacks on sight.
    const swings = before.room.occupants.some(
      (who) => mobKey(who.name) === fell.key && this.swingsFirst(who, before)
    );
    const owed = attackers.filter((name) => swings || mobKey(name) !== fell.key);
    if (owed.length > 0) this.owed = { names: owed, room };
  }

  /** That Off was the fight breaking for a command: its monsters are owed their attack. */
  broke(): readonly string[] {
    this.owed = this.ended;
    this.ended = null;
    return this.owed?.names ?? [];
  }

  /**
   * Every state: a new engagement or another room settles the debt for good.
   * `fallen` is the target's name when one of it left the room on this state
   * (`fallenTarget`); another room or another target forgets it.
   */
  observe(state: CharacterState, fallen: string | null): void {
    const fell = this.fell;
    const aim = state.combat.target === null ? null : mobKey(state.combat.target);
    if (fell !== null && (!sameVisit(state.room, fell.room) || (aim !== null && aim !== fell.key)))
      this.fell = null;
    if (fallen !== null)
      this.fell = { key: fallen, room: { name: state.room.name, arrival: state.room.arrival } };
    const owed = this.owed;
    if (owed === null) return;
    const engaged = state.inCombat || state.combat.target !== null;
    if (engaged || !sameVisit(state.room, owed.room)) {
      this.owed = null;
    }
  }

  /** The owed monsters `state`'s room still lists and the tracker has not filed as attackers. */
  owedIn(state: CharacterState): readonly string[] {
    if (this.owed === null) return [];
    const here = new Set(
      state.room.occupants.filter((who) => who.kind !== 'player').map((who) => mobKey(who.name))
    );
    const filed = new Set(state.combat.attackers.map(mobKey));
    return this.owed.names.filter((name) => here.has(mobKey(name)) && !filed.has(mobKey(name)));
  }

  forget(): void {
    this.ended = null;
    this.owed = null;
    this.fell = null;
  }
}
