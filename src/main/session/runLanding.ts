/**
 * Where a run out of a fight landed and what has happened there since, kept
 * by the hang-up (`Safety`) and the teleport (`FleeGoto`), one record each:
 * either stays off while the run got the character clear. See
 * `mudengine-automation` › `parts/safety.md`.
 */
import type { CharacterState } from '../../shared/character';
import { rowPeaceFor, type MobRule } from '../../shared/mobRules';
import type { AfterRun } from '../../shared/safety';
import { roomAddress } from '../../shared/world';

/** Where a run landed: the health it had there, and whether a monster stood in the room. */
export interface Landing {
  readonly hp: number;
  readonly beside: boolean;
}

/** A monster in the room that no `friend` or *Not Hostile* row excuses. An unplaced name counts. */
function monsterHere(state: CharacterState, rules: readonly MobRule[]): boolean {
  return state.room.occupants.some(
    (who) => who.kind !== 'player' && rowPeaceFor(rules, who) === null
  );
}

/**
 * The room as a landing remembers it: its address, else its name where the
 * realm could not place it, else null. Two unplaced rooms of one name read as
 * one room; a room with neither is never a landing.
 */
function roomKey(room: CharacterState['room']): string | null {
  return roomAddress(room) ?? (room.name === null ? null : `name:${room.name}`);
}

/**
 * What has happened since a run landed, or null while it is still clear.
 * Attacked there, hurt since, or a monster that stood in the room when it
 * printed is the run caught: Rayzor landed beside an angry salamander at 24%
 * and was told nothing attacked there (2026-11-12). A monster in a room that
 * printed without it walked in afterwards, since the server lists what
 * follows a move after the room (`Exits.cs:165`), and that is followed: Rayzor
 * at 31% was hung up on one before a second run was tried (2026-11-16), and
 * Cretin at 14% on the one behind his second (2026-11-27).
 */
function sinceLanding(
  landing: Landing,
  state: CharacterState,
  rules: readonly MobRule[]
): AfterRun | null {
  const hp = state.vitals.hp;
  if (state.combat.attackers.length > 0 || hp === null || hp < landing.hp) return 'caught';
  if (!monsterHere(state, rules)) return null;
  return landing.beside ? 'caught' : 'followed';
}

/** What `RunLanding.read` answers: no landing kept, still clear, or how it ended. */
export type LandingRead = 'none' | 'clear' | AfterRun;

/** One run's landing, kept while the character stands in the room it landed in. */
export class RunLanding {
  private at: (Landing & { readonly room: string }) | null = null;
  private said = false;

  /** The landing kept, or null. */
  get landing(): Landing | null {
    return this.at;
  }

  /**
   * A run landed in the room `state` shows. `atLeast` is the health of the
   * landing before it, where a monster followed that one in: health lost on
   * the way is health lost since the run got out. An unknown health or a room
   * with no address or name is never a run that got out.
   */
  land(state: CharacterState, rules: readonly MobRule[], atLeast: number | null = null): void {
    const hp = state.vitals.hp;
    const room = roomKey(state.room);
    this.said = false;
    this.at =
      hp === null || room === null
        ? null
        : { hp: Math.max(hp, atLeast ?? hp), beside: monsterHere(state, rules), room };
  }

  drop(): void {
    this.at = null;
    this.said = false;
  }

  /**
   * What has become of the landing. Another room is no landing at all: the
   * record is dropped, since nothing it says is about where the character is.
   */
  read(state: CharacterState, rules: readonly MobRule[]): LandingRead {
    const seen = this.peek(state, rules);
    if (seen === 'none') this.drop();
    return seen;
  }

  /** `read` that keeps the record, for a question asked ahead of the line's own read. */
  peek(state: CharacterState, rules: readonly MobRule[]): LandingRead {
    if (this.at === null || roomKey(state.room) !== this.at.room) return 'none';
    return sinceLanding(this.at, state, rules) ?? 'clear';
  }

  /** True the first time it is asked since the landing: what is said of it is said once. */
  sayOnce(): boolean {
    if (this.said) return false;
    this.said = true;
    return true;
  }
}
