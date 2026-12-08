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
 * behind its leader is asked nothing: on a lap that is every step.
 */
import { t } from '../app/i18n';
import { follows, joinedMember, type CharacterState } from '../../shared/character';
import type { Block } from '../../shared/blocks';
import { REREAD_ROOM } from '../../shared/commands';
import { tuning } from '../app/tuning';
import type { CommandQueue } from './CommandQueue';

export class ArrivalReread {
  private state: CharacterState | null = null;

  constructor(private readonly queue: Pick<CommandQueue, 'enqueue'>) {}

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
  }
}
