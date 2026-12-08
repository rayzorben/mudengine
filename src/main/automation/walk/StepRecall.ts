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
 */
import { monstersCounted, type CharacterState } from '../../../shared/character';
import type { CommandQueue } from '../CommandQueue';
import { isQueuedStep } from './ports';

export class StepRecall {
  /** The arrival last seen, and how many in it were not players then. */
  private seen: { arrival: number; others: number } | null = null;
  /** Whether the last state had one more of them than the state before it, in the same arrival. */
  private grew = false;

  constructor(private readonly queue: Pick<CommandQueue, 'queued'>) {}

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
