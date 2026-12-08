/**
 * The steps a walk still owed when it stopped, kept for the map and the
 * Navigation card until a new walk is planned.
 *
 * A stopped route stays drawn so the player can see where it was going and
 * walk the rest by hand (user, 2026-12-07). A room on the kept way that the
 * character walks into takes it and every step before it off, the same as a
 * confirmed step does while walking. See `mudengine-automation` ›
 * parts/walking.md.
 */
import type { RoomId, RouteStep } from '../../../shared/world';

export class KeptWay {
  private steps: readonly RouteStep[] = [];
  private at: RoomId | null = null;

  /** The walk stopped in `steps[0].from` with these steps still owed. */
  keep(steps: readonly RouteStep[]): void {
    this.steps = steps;
    this.at = steps[0]?.from ?? null;
  }

  /** A new walk was planned. True when something was dropped. */
  clear(): boolean {
    if (this.steps.length === 0) return false;
    this.steps = [];
    return true;
  }

  /**
   * The character stands in `here`. Where that is a room the kept way enters,
   * the steps up to it are walked. True when the way changed.
   */
  follow(here: RoomId | null): boolean {
    // Asked on every status line; the way is searched only when the room changes.
    if (here === this.at) return false;
    this.at = here;
    if (here === null || this.steps.length === 0) return false;
    const reached = this.steps.findIndex((step) => step.to === here);
    if (reached < 0) return false;
    this.steps = this.steps.slice(reached + 1);
    return true;
  }

  get owed(): readonly RouteStep[] {
    return this.steps;
  }
}
