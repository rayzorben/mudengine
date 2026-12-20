/*
 * A lap's wait for what has not been read yet: a leg whose every block stands
 * only on an unread fact (`awaitsSheet`: the level or a door's skill before
 * `st` answers, the purse before `i`, the statline's health) is planned again
 * after `loop.sheetWaitMs`, up to `loop.sheetWaits` times, before the stop is
 * skipped as any refused leg is. Soul's lap back from a reconnect skipped the
 * assassin's throne room over a locked door planned 3 s before the `st` asked
 * on entry answered (2026-12-20). `LoopRunner` composes this; the hold it puts
 * on the lap is `LoopHold` `unread`.
 */
import type { Route } from '../../shared/world';
import { awaitsSheet } from '../../shared/routeBlocks';

export class SheetWait {
  /** Waits spent since the lap last planned a leg, started or was resumed. */
  private spent = 0;
  /** Until when the current wait holds: only its timer plans again meanwhile. */
  private until = 0;

  /**
   * Whether `route` is a leg to wait on rather than refuse, spending one of
   * `budget` waits of `ms` from `now` where it is. Each wait after the first
   * is not said again: `first` tells the caller whether to say it.
   */
  take(route: Route, now: number, ms: number, budget: number): { first: boolean } | null {
    const blocks = route.blocked ? (route.blocks ?? []) : [];
    if (blocks.length === 0 || !blocks.every(awaitsSheet) || this.spent >= budget) return null;
    this.spent += 1;
    this.until = now + ms;
    return { first: this.spent === 1 };
  }

  /** Whether a wait is holding the lap at `now`. */
  holds(now: number): boolean {
    return this.until > now;
  }

  /** A leg planned, or the lap started, came back online or was resumed. */
  reset(): void {
    this.spent = 0;
    this.until = 0;
  }
}
