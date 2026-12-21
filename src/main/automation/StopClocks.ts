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

export class StopClocks {
  /** The stop stood in on a leg and what was seen there. */
  private leg: (Visit & { index: number }) | null = null;

  /** A new run or another loop: nothing seen on a leg is kept. */
  reset(): void {
    this.leg = null;
  }

  /**
   * The stop being left: its clock, where the visit cleared it. Cleared is a
   * monster seen during the visit and none now; one left with a monster in it
   * is a fight walked out of, and an occupant the client cannot place counts
   * as a monster, since *the room is clear* is the reassuring answer.
   *
   * Nothing seen resets nothing on an ordinary loop: the clock was wrong or
   * somebody else took the kill, and writing *now* would sit the lap out of a
   * lair that is standing. A clock longer than the recheck (a boss's hours) is
   * looked at again after it, half the clock on a boss loop. On a refill loop a
   * stop found empty once its clock is up (or never cleared) is looked at
   * again `loop.refillRecheckSeconds` later: its slot comes back on the first
   * entry some time after its delay, and another player's lap takes it if they
   * walk in first. True when that recheck was set; empty before its clock, the
   * clock stands.
   */
  leaving(
    loop: Loop,
    stop: LoopStop,
    visit: Visit,
    cleared: Map<string, number>,
    now: number
  ): boolean {
    if (stop.every === undefined) return false;
    if (visit.saw && visit.clear) {
      cleared.set(stop.room, now);
      return false;
    }
    if (visit.saw) return false;
    if (loop.byRefill === true) {
      const again = tuning().loop.refillRecheckSeconds;
      if ((arrivalDue(stop, cleared, 0) ?? 0) > now + again * 1000) return false;
      cleared.set(stop.room, now - (stop.every - again) * 1000);
      return true;
    }
    const recheck =
      loop.arriveAfter === undefined
        ? emptyRecheckSeconds(loop)
        : Math.max(emptyRecheckSeconds(loop), stop.every * tuning().loop.missedClockShare);
    if (stop.every > recheck) cleared.set(stop.room, now - (stop.every - recheck) * 1000);
    return false;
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
