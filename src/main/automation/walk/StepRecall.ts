/**
 * A step still in the queue when a monster comes into the room is taken back,
 * so the room is decided again before anything leaves it (the user,
 * 2026-12-07). The server writes the room and what walks in after it in one
 * read: on Yang's Redstone Tunnel the step went 2 ms before `A stone
 * elemental stomps in from the northeast.` was read, and the walk carried on
 * through two more rooms with the elementals swinging. The queue holds every
 * send until the read is through (`CommandQueue.drain`), and this says the
 * step held there is no longer the one the room wants. See
 * `mudengine-automation` › parts/walking.md › *A monster coming in takes back
 * the step not yet sent*.
 *
 * And a step still in the queue when another move goes out is not sent behind
 * it (`notOvertaken`).
 */
import { monstersCounted, type CharacterState } from '../../../shared/character';
import type { CommandQueue } from '../CommandQueue';
import { t } from '../../app/i18n';
import type { WalkClock } from './clock';
import { isQueuedStep, type WalkerEvents } from './ports';

export class StepRecall {
  /** The arrival last seen, and how many in it were not players then. */
  private seen: { arrival: number; others: number } | null = null;
  /** Whether the last state had one more of them than the state before it, in the same arrival. */
  private grew = false;

  constructor(
    private readonly queue: Pick<CommandQueue, 'queued'>,
    private readonly events: Pick<WalkerEvents, 'pendingMoves' | 'notice'> = {},
    private readonly clock: Pick<WalkClock, 'afterStep'> | null = null
  ) {}

  /**
   * The step's `stillWanted`: false where another move went out while it
   * waited its turn, since the step may be from a room being left. `again`
   * then asks the holds, and `Holds.holdForOtherMove` waits for that move and
   * plans from where it lands. Jeroboam's `sys go sil` went out ahead of a
   * lap's queued `s`, and the `s` followed on the go's own prompt, out of the
   * Halls of the Dead (`2026-12-30_09-16-05_jeroboam.mudcap.jsonl`, t=52093).
   */
  notOvertaken(command: string, again: () => void): () => boolean {
    const owed = this.events.pendingMoves?.() ?? 0;
    return () => {
      if ((this.events.pendingMoves?.() ?? 0) <= owed) return true;
      this.events.notice?.(t('automation.walk.stepOvertaken', { command }), 'walk-step-overtaken');
      this.clock?.afterStep(0, again);
      return false;
    };
  }

  /** Every state, walking or not, so the count is this arrival's own. An unknown occupant counts. */
  noteRoom(state: CharacterState): void {
    const arrival = state.room.arrival;
    const others = monstersCounted(state);
    this.grew = this.seen?.arrival === arrival && others > this.seen.others;
    this.seen = { arrival, others };
  }

  /** Whether someone came into the room on the last state while the walk's step waited in the queue. */
  cameIn(): boolean {
    return this.grew && this.queue.queued(isQueuedStep);
  }
}
