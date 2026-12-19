/**
 * Stand still a moment in the room just arrived in, where something in the
 * room behind may be about to walk in after the character. The room block is
 * printed before the server moves any follower in (`Exits.cs:165`), so it
 * lists the room without them. Decides nothing about the monsters: it only
 * stops the walk deciding before they are listed, so a lap can stop and fight
 * them. On a run with auto-combat off nothing fights them, and the wait gave
 * them their swings (Cretin, 2026-12-19: 320 ms a room). The capture and the
 * measurement behind `walk.followSettleMs` are in `mudengine-automation` ›
 * *A room block is the room before whatever followed the character in*.
 */
import type { CharacterState } from '../../../shared/character';
import { countMobs } from '../RuleEngine';
import type { WalkerEvents } from './ports';

export class FollowSettle {
  /**
   * Whether the room the step in flight is leaving held a monster: the one fact
   * that says a follower is possible. Kept from the last state seen in the
   * departure room rather than from the state the step was sent against,
   * because a monster that charges in while the step is on the wire is the
   * case this exists for: five saracens did exactly that, 1.3 seconds after
   * `e` had gone out and 0.8 seconds before the room the client walked them
   * into.
   */
  private mobsBehind = false;

  constructor(private readonly events: Pick<WalkerEvents, 'combatOn'>) {}

  /**
   * The room the character stands in, which anything that follows follows out of.
   *
   * `countMobs` and not `countThreats`: what follows is decided by the server's
   * own `CurrentTarget`, which this client cannot read, so a monster whose row
   * the realm does not hold is one that may follow. It stops at `kind`: an
   * `unknown` is far likelier to be a person, and a person drags nothing.
   */
  noteRoomBehind(state: CharacterState): void {
    this.mobsBehind = countMobs(state.room.occupants) > 0;
  }

  /** A walk started or stopped: no room behind. */
  forget(): void {
    this.mobsBehind = false;
  }

  /**
   * Whether the step just arrived waits out the settle: spent by the arrival
   * it was recorded for, since the room ahead is the next step's.
   */
  settles(): boolean {
    const settles = this.mobsBehind && this.events.combatOn?.() === true;
    this.mobsBehind = false;
    return settles;
  }
}
