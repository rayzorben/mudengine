/**
 * How long the page's thread was held, read off a short timer running late.
 *
 * The browser's own long tasks are the better figure and only Chromium has
 * them: Firefox and Safari list no `longtask` entry type, so a tab there
 * reported none in the minute it was sent 29 MB (`logs/web.log`, 2026-12-06).
 * A timer runs late by as long as the thread was busy when it came due, in
 * every browser. Only while the tab is in front: a hidden tab's timers are
 * held back to a second or more, and a frozen one's do not run at all, so the
 * tick after any time out of sight is not judged.
 */

/** How often the timer is due. A stall shorter than this can fall between two ticks. */
export const STALL_TICK_MS = 50;
/** Lateness that counts: the browser's own long-task threshold. */
const STALL_MS = 50;

export interface Stalls {
  stalls: number;
  stallMs: number;
  longestStallMs: number;
}

export class StallWatch {
  private due: number | null = null;
  private count = 0;
  private total = 0;
  private longest = 0;

  /**
   * @param now A clock a wall-clock correction does not move.
   * @param inFront Whether the tab is in front, asked at each tick.
   */
  constructor(
    private readonly now: () => number,
    private readonly inFront: () => boolean
  ) {}

  /** The timer fired. */
  tick(): void {
    const at = this.now();
    if (!this.inFront()) {
      this.due = null;
      return;
    }
    const late = this.due === null ? 0 : at - this.due;
    if (late >= STALL_MS) {
      this.count += 1;
      this.total += late;
      this.longest = Math.max(this.longest, late);
    }
    this.due = at + STALL_TICK_MS;
  }

  /** The tab went out of sight or came back: the next tick starts over. */
  outOfSight(): void {
    this.due = null;
  }

  /** The figures since the last take. */
  take(): Stalls {
    const figures = { stalls: this.count, stallMs: this.total, longestStallMs: this.longest };
    this.count = this.total = this.longest = 0;
    return figures;
  }
}
