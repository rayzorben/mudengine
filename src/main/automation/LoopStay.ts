/*
 * The two waits of a loop with a `stay` stop (`LoopStop.stay`): standing in
 * the stay's room until a stop on a clock is due, and standing in a clocked
 * room reached before its monster is back, which a loop with `arriveAfter`
 * (a boss loop) waits too. `LoopRunner` composes this and
 * keeps the dwell timer; this says how long each wait is, when it is over, and
 * whether the fight in the stay's room still holds the lap.
 * The reasoning is in `mudengine-automation` › `parts/loops.md`.
 */
import {
  arrivalDue,
  nextDue,
  splitStop,
  staysAt,
  type Loop,
  type LoopStop,
  type LoopWait
} from '../../shared/loops';
import type { RoomId } from '../../shared/world';
import { tuning } from '../app/tuning';

export class LoopStay {
  private wait: LoopWait | null = null;
  /** The room of the stay the lap is in or is leaving; null where the client could not place the stop. */
  private room: RoomId | null = null;
  /** The stay's clock came round and the lap is on its way out of the stay's room. */
  private leaving = false;

  /** The wait the lap is in, for the card and the activity log; null in none. */
  get current(): LoopWait | null {
    return this.wait;
  }

  /**
   * The lap reached the stop at `index`, which is `room`: how long it stands
   * there in milliseconds, or null for a stop this unit has no say over.
   */
  arrive(
    loop: Loop,
    index: number,
    room: RoomId | null,
    cleared: ReadonlyMap<string, number>,
    now: number
  ): number | null {
    this.forget();
    const stop = loop.stops[index];
    if (stop === undefined) return null;
    if (loop.arriveAfter !== undefined && !hasStay(loop))
      return this.awaitBoss(loop, stop, cleared, now);
    if (!hasStay(loop)) return null;
    if (staysAt(stop, loop.stops)) {
      const due = nextDue(loop, cleared);
      if (due === null) return null;
      const until = Math.max(due.at, now);
      this.wait = { kind: 'stay', until, stop: splitStop(due.stop).name };
      this.room = room;
      return until - now;
    }
    if (stop.every === undefined) return null;
    // The stated regen is the earliest the room refills; the server's pass comes up to a minute later.
    const stand = Math.max(tuning().loop.stayAwaitSeconds, stop.linger ?? 0) * 1000;
    this.wait = { kind: 'regen', until: now + stand, stop: splitStop(stop).name };
    return stand;
  }

  /**
   * A loop with `arriveAfter` at a clocked stop: stand until `arriveAfter` past
   * its clock, no longer than `loop.clockedWaitSeconds` of it, and then
   * `loop.stayAwaitSeconds` more, since the stated regen is the earliest the
   * room refills. A kill there ends the wait (`cleared`).
   */
  private awaitBoss(
    loop: Loop,
    stop: LoopStop,
    cleared: ReadonlyMap<string, number>,
    now: number
  ): number | null {
    const due = arrivalDue(stop, cleared, (loop.arriveAfter ?? 0) * 1000);
    if (due === null) return null;
    const { stayAwaitSeconds, clockedWaitSeconds } = tuning().loop;
    const early = Math.min(Math.max(0, due - now), clockedWaitSeconds * 1000);
    const stand = early + Math.max(stayAwaitSeconds, stop.linger ?? 0) * 1000;
    this.wait = { kind: 'regen', until: now + stand, stop: splitStop(stop).name };
    return stand;
  }

  /**
   * Whether the fight around the lap no longer holds it: the stay's clock has
   * come round and the character stands in the stay's room, at `here`. A fight
   * anywhere else is the lap's own, the one it ran from included. A character
   * the client cannot place is taken to be where the lap last stood: holding
   * there would stand the lap in a fight that never ends, with no clock left
   * to let it go. Not a pure question: the first answer from another room ends
   * the leaving.
   */
  leavesFight(now: number, here: RoomId | null): boolean {
    const there = here === null || this.room === null || here === this.room;
    if (this.wait?.kind === 'stay') return there && this.wait.until <= now;
    if (!there) this.leaving = false;
    return this.leaving;
  }

  /** Whether the room waited in has been cleared, which ends that wait early. */
  cleared(sawMonster: boolean, roomClear: boolean): boolean {
    return this.wait?.kind === 'regen' && sawMonster && roomClear;
  }

  /**
   * The lap walks on from the stop. The stop a stay was left for, by name, so
   * the caller walks to it and says so; null where no stay ended.
   */
  leave(): string | null {
    const left = this.wait?.kind === 'stay' ? this.wait.stop : null;
    this.wait = null;
    this.leaving = left !== null;
    return left;
  }

  /** The lap stopped, or reached another stop: no wait and no fight to leave. */
  forget(): void {
    this.wait = null;
    this.room = null;
    this.leaving = false;
  }
}

function hasStay(loop: Loop): boolean {
  return loop.stops.some((stop) => staysAt(stop, loop.stops));
}

/**
 * How soon a clocked stop found empty is looked at again, in seconds. In a
 * loop with a stay the lap goes back to the stay's room meanwhile, so the
 * look is soon; any other loop keeps `emptyRecheckSeconds`.
 */
export function emptyRecheckSeconds(loop: Loop): number {
  return hasStay(loop) ? tuning().loop.stayRecheckSeconds : tuning().loop.emptyRecheckSeconds;
}
