/**
 * The walk's two timers, and the only ones any part of it arms: the step's
 * deadline and the hold's re-ask.
 *
 * Each is a slot, not a list, and `Walker` has always relied on that: a hold
 * that takes the walk assigns the beat outright, `reaskAfter` arms one only
 * while none is pending, and `clear` puts both down wherever a step is
 * answered or a walk ends. So the slots are one object handed to `Walker`,
 * `Holds` and `Barriers` (todo 740) rather than a timer in each, and
 * `Walker.dispose` disposes it once. See `mudengine-automation` ›
 * `parts/walking.md`.
 */
import { deadline, type Deadline } from '../../app/deadline';

export class WalkClock {
  private step: Deadline | null = null;
  private hold: NodeJS.Timeout | null = null;

  /**
   * Arms the step's deadline: the send, the answer, the prompt, an `open`.
   *
   * The deadline already in the slot is put down first. Left running, a
   * door's deadline (an `open` or a bash) under the wait for a queued `sn`
   * fired rooms later, emptied the slot under the step then in flight, and
   * stopped Yang's walk with *nothing came back after se* for a step the
   * server had answered (`2026-11-20_16-05-02_yang.mudcap.jsonl`, t=29394008).
   *
   * Judged after the input waiting at it is read (`deadline`): with main held
   * for 12.7 seconds, the nudge for Yang's `e` went out 12 ms before the room
   * answering it was read (OCI, 2026-12-11 01:23:48 UTC).
   */
  afterStep(ms: number, then: () => void): void {
    this.step?.clear();
    this.step = deadline(
      ms,
      () => {
        this.step = null;
        then();
      },
      false
    );
  }

  /** Arms the hold's re-ask: a beat standing still, then the question again. */
  afterHold(ms: number, then: () => void): void {
    this.hold = setTimeout(() => {
      this.hold = null;
      then();
    }, ms);
    this.hold.unref?.();
  }

  /** Whether a hold's re-ask is pending. */
  get beating(): boolean {
    return this.hold !== null;
  }

  /** Puts both down. */
  clear(): void {
    if (this.hold !== null) {
      clearTimeout(this.hold);
      this.hold = null;
    }
    this.step?.clear();
    this.step = null;
  }

  dispose(): void {
    this.clear();
  }
}
