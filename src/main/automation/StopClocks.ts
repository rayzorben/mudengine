/*
 * When a loop stop's clock starts: on leaving the stop dwelt at
 * (`LoopRunner.noteLeaving`), and, on a `byRefill` loop, on walking out of a
 * stop room cleared on a leg. The clocks themselves are the runner's
 * `clearedAt`, handed in. See `mudengine-automation` › `parts/loops.md`, *A
 * refill loop picks the room back soonest*.
 */
import { arrivalDue, type Loop, type LoopStop } from '../../shared/loops';
import { tuning } from '../app/tuning';
import { emptyRecheckSeconds } from './LoopStay';

/** What a visit to a stop saw: a monster at some point, and none at the last look. */
export interface Visit {
  saw: boolean;
  clear: boolean;
}

/** What leaving set: a refill stop looked at again soon, or a boss's room looked at again at `due`. */
export type Leaving = { kind: 'refill' } | { kind: 'boss'; due: number } | null;

export class StopClocks {
  /** The stop stood in on a leg and what was seen there. */
  private leg: (Visit & { index: number }) | null = null;

  /** A new run or another loop: nothing seen on a leg is kept. */
  reset(): void {
    this.leg = null;
  }

  /**
   * The stop being left: its clock, where the visit cleared it. Cleared is a
   * monster seen during the visit and none now; on an ordinary loop one left
   * with a monster in it is a fight walked out of, and an occupant the client
   * cannot place counts as a monster, since *the room is clear* is the
   * reassuring answer. On a boss loop (`arriveAfter`) a room left with
   * monsters in it is the boss's lair: the boss's kill is read from the fight
   * log on leaving (`LoopRunner.step`), and a boss not met is looked at again
   * as an empty room is, never sooner than a kill already read. Soul walked
   * back to the Sandbar and the tasloi every lap (2026-12-21).
   *
   * Nothing seen resets nothing on an ordinary loop: the clock was wrong or
   * somebody else took the kill, and writing *now* would sit the lap out of a
   * lair that is standing. A clock longer than the recheck (a boss's hours) is
   * looked at again after it, half the clock on a boss loop. On a refill loop a
   * stop found empty once its clock is up (or never cleared) is looked at
   * again `loop.refillRecheckSeconds` later: its slot comes back on the first
   * entry some time after its delay, and another player's lap takes it if they
   * walk in first. Answers that recheck, or a boss loop's, when one was set;
   * empty before its clock, the clock stands.
   */
  leaving(
    loop: Loop,
    stop: LoopStop,
    visit: Visit,
    cleared: Map<string, number>,
    now: number
  ): Leaving {
    if (stop.every === undefined) return null;
    if (visit.saw && visit.clear) {
      cleared.set(stop.room, now);
      return null;
    }
    if (visit.saw && loop.arriveAfter === undefined) return null;
    if (loop.byRefill === true) {
      const soon = tuning().loop.refillRecheckSeconds;
      if ((arrivalDue(stop, cleared, 0) ?? 0) > now + soon * 1000) return null;
      cleared.set(stop.room, now - (stop.every - soon) * 1000);
      return { kind: 'refill' };
    }
    const recheck =
      loop.arriveAfter === undefined
        ? emptyRecheckSeconds(loop)
        : Math.max(emptyRecheckSeconds(loop), stop.every * tuning().loop.missedClockShare);
    const again = now - (stop.every - recheck) * 1000;
    // Never earlier than a clock already held: the kill read on leaving.
    if (stop.every <= recheck || again <= (cleared.get(stop.room) ?? -Infinity)) return null;
    cleared.set(stop.room, again);
    return loop.arriveAfter === undefined ? null : { kind: 'boss', due: now + recheck * 1000 };
  }

  /**
   * A status line on a `byRefill` loop: `at` is the stop stood in on a leg, -1
   * anywhere else (the dwell included). A stop with a regen just walked out of
   * cleared has its clock started; answers that stop, else null.
   */
  onLine(
    loop: Loop,
    at: number,
    monsters: boolean,
    cleared: Map<string, number>,
    now: number
  ): LoopStop | null {
    const before = this.leg;
    if (before !== null && before.index === at) {
      if (monsters) before.saw = true;
      before.clear = !monsters;
      return null;
    }
    this.leg = at === -1 ? null : { index: at, saw: monsters, clear: !monsters };
    const left = before === null ? undefined : loop.stops[before.index];
    if (loop.byRefill !== true || left?.every === undefined) return null;
    if (!before?.saw || !before.clear) return null;
    cleared.set(left.room, now);
    return left;
  }
}
