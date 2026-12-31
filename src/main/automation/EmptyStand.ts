/*
 * Whether a loop's stand at a stop ends before its 2 s (`loop.dwellMs`): the
 * stop's room has been read and `Also here:` named no monster. `LoopRunner`
 * composes this and keeps the dwell timer. The 2 s stays as the limit for a
 * room not read yet. Measured on OCI, 24 to 31 Dec 2026: 114,045 arrivals
 * listed no monster, 105,708 of them stood the 2 s and left, 65 hours in all;
 * 548 (0.5%) were followed by a fight one or two seconds later, a monster
 * that walked in or rose, which the lap now leaves for its next visit.
 */
import {
  fightIsRunning,
  isBlinding,
  monstersHere,
  placedOn,
  type CharacterState
} from '../../shared/character';
import { roomAddress, type RoomId } from '../../shared/world';

/** What a line changes for the stand: it ends now, or it gets back what is left of its time. */
export type StandTurn = 'end' | 'restore';

/**
 * Whether the state shows `stop` itself, read from its own room block, with
 * nothing to fight in it. A room too dark to print a block, a guessed room
 * and any other room are not read; someone the client cannot place as a
 * player counts as a monster (`monstersHere`).
 */
export function readEmpty(state: CharacterState, stop: RoomId | null): boolean {
  const { room } = state;
  if (stop === null || roomAddress(room) !== stop || isBlinding(room.light)) return false;
  const placed = placedOn(room.resolvedBy);
  if (placed !== 'own' && placed !== 'before') return false;
  return !monstersHere(state) && !fightIsRunning(state);
}

export class EmptyStand {
  /** The stand is the plain one a walk arrived at: no `linger`, no clock waited for, no knock. */
  private allowed = false;
  /** The stand was ended on an empty read, and nothing since has given it back. */
  private ended = false;

  /** A stop was reached. Every other stand keeps its whole time (`allowed` false). */
  begin(allowed: boolean): void {
    this.allowed = allowed;
    this.ended = false;
  }

  /**
   * One state during the stand. `end` the first time the room reads empty;
   * `restore` when a monster shows after that, or a step is out, so the
   * monster that came in a moment after the room is still stood for. A
   * monster seen at any point in the visit keeps the stand whole.
   */
  read(
    state: CharacterState,
    stop: RoomId | null,
    sawMonster: boolean,
    moveInFlight: boolean
  ): StandTurn | null {
    if (!this.allowed) return null;
    const empty = !sawMonster && !moveInFlight && readEmpty(state, stop);
    if (empty === this.ended) return null;
    this.ended = empty;
    return empty ? 'end' : 'restore';
  }
}
