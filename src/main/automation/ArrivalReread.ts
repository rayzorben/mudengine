/**
 * A monster or player walking into this room: one bare Enter, straight away.
 *
 * The arrival sentence names the newcomer and nothing else, and a monster's
 * is realm data (`MobType.MoveMessage`) split by position, so the occupant can
 * land unplaced or not at all. The reprint is the server's own `Also here:`,
 * which auto-combat and the room list read as soon as it comes (the user,
 * 2026-12-08). Above walking so it is not queued behind a step out of the
 * room; a step that lands first makes it a reprint of the wrong room, so it
 * is dropped then. A burst of arrivals is one Enter. The party walking in
 * behind its leader is asked nothing: on a lap that is every step. Nor is
 * anything asked while a step is unanswered: the server runs the step first,
 * so the Enter prints the room the step lands in right behind that room's
 * own listing (Cretin on OCI, 2026-12-12: ten bats, one more reprint and one
 * more command ahead of the room spell). That is recorded, once a room.
 */
import { t } from '../app/i18n';
import { follows, joinedMember, type CharacterState } from '../../shared/character';
import type { Block } from '../../shared/blocks';
import { REREAD_ROOM } from '../../shared/commands';
import type { NoticeSink } from '../../shared/decisionSettings';
import { tuning } from '../app/tuning';
import type { CommandQueue } from './CommandQueue';

export class ArrivalReread {
  private state: CharacterState | null = null;
  /** The visit (`Room.arrival`) the held Enter was last recorded for. */
  private heldAt: number | null = null;

  constructor(
    private readonly queue: Pick<CommandQueue, 'enqueue'>,
    /** Whether a move is still unanswered (`CharacterTracker.pendingMoves`). */
    private readonly moveInFlight: () => boolean,
    /** Recorded and not printed (`arrival-reread-held`): on a lap it is most steps into a lair. */
    private readonly notice: NoticeSink
  ) {}

  onCharacter(state: CharacterState): void {
    this.state = state;
  }

  onBlock(block: Block): void {
    const state = this.state;
    if (state === null) return;
    if (block.type === 'player-arrives-room') {
      const player = block.groups['player'] ?? '';
      if (joinedMember(state, player) !== undefined || follows(state, player)) return;
    } else if (block.type !== 'mob-arrives-room') return;
    const arrival = state.room.arrival;
    if (this.moveInFlight()) {
      if (this.heldAt !== arrival) {
        this.heldAt = arrival;
        this.notice(t('automation.routines.arrivalHeld'), 'arrival-reread-held');
      }
      return;
    }
    this.queue.enqueue({
      command: REREAD_ROOM,
      priority: 'look',
      coalesceKey: 'probe:room-arrival',
      // Worthless late: by then the room has been listed by something else or the thing has left.
      expiresAt: Date.now() + tuning().combat.roundCommandExpiryMs,
      stillWanted: () => this.state?.room.arrival === arrival,
      reason: t('automation.routines.reasonArrival')
    });
  }

  reset(): void {
    this.state = null;
    this.heldAt = null;
  }
}
