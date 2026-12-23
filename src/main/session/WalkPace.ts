/**
 * How long a step of this walk takes when nothing holds it: the median of
 * the last `tuning.arrival.paceSteps` steps that were confirmed one after the
 * other with no hold between them, so a fight or a rest on the way does not
 * slow the running figure (`ArrivalReads`).
 */
import { median } from '../../shared/median';
import type { WalkHold } from '../../shared/walk';
import { tuning } from '../app/tuning';

export class WalkPace {
  private done: number | null = null;
  private at = 0;
  private clean = true;
  private gaps: number[] = [];

  /** The walk as pushed: its confirmed steps, its hold, and when. */
  observe(done: number, hold: WalkHold, now: number): void {
    if (hold !== null) this.clean = false;
    if (done === this.done) return;
    // Two steps pushed together say nothing of the pace.
    if (this.done !== null && done === this.done + 1 && this.clean && now > this.at) {
      this.gaps = [...this.gaps, now - this.at].slice(-tuning().arrival.paceSteps);
    }
    this.done = done;
    this.at = now;
    this.clean = hold === null;
  }

  /** Milliseconds a step, or null before two clean steps. */
  get stepMs(): number | null {
    return median(this.gaps);
  }

  reset(): void {
    this.done = null;
    this.clean = true;
    this.gaps = [];
  }
}
