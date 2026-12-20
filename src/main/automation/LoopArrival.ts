/*
 * A loop stating `arriveAfter`, a ring with bosses on it, or `byRefill`: when
 * the lap leaves for each clocked stop, from how long the walk there takes. `LoopRunner`
 * composes this; the wait at a boss reached early is `LoopStay`'s. The
 * reasoning is in `mudengine-automation` › `parts/loops.md`, *A boss loop
 * leaves its ring to arrive after the clock*.
 */
import { arrivalDue, type Loop, type StopTiming } from '../../shared/loops';
import { tuning } from '../app/tuning';

export interface ArrivalPlanner {
  /** Steps of the walk from where the character stands to stop `index`; null where no way is planned. */
  stepsTo(index: number): number | null;
  /** Whether the character stands in stop `index`'s room, so a walk planned now is that stop's. */
  standsAt(index: number): boolean;
}

export class LoopArrival {
  /** Walks planned from a stop's own room, `from>to` by stop index, kept until the loop's options change. */
  private readonly leads = new Map<string, number | null>();

  /** A new run, another loop, or its options reloaded: nothing planned is kept. */
  reset(): void {
    this.leads.clear();
  }

  /**
   * How `dueStop` times the loop's clocked stops from stop `from`, or null for a
   * loop that states neither `arriveAfter` nor `byRefill`. A walk is planned only
   * for a stop due within `loop.leadWindowSeconds`: one further off leaves later
   * anyway, and each plan is a route search on this thread. A `byRefill` loop
   * weighs every stop by its walk, so it plans them all, kept by stop pair.
   */
  timing(
    loop: Loop,
    from: number,
    cleared: ReadonlyMap<string, number>,
    now: number,
    planner: ArrivalPlanner
  ): StopTiming | null {
    const byRefill = loop.byRefill === true;
    if (loop.arriveAfter === undefined && !byRefill) return null;
    const afterMs = (loop.arriveAfter ?? 0) * 1000;
    const { leadWindowSeconds, clockedWaitSeconds } = tuning().loop;
    const stepMs = tuning().hunting.stepMs;
    return {
      afterMs,
      slackMs: clockedWaitSeconds * 1000,
      lead: (index) => {
        const stop = loop.stops[index];
        const due = stop === undefined ? null : arrivalDue(stop, cleared, afterMs);
        if (!byRefill && (due === null || due - now > leadWindowSeconds * 1000)) return null;
        // Planned from anywhere but stop `from` (a stop given up on, a lap
        // begun off the ring), the walk is this room's alone and is not kept.
        if (!planner.standsAt(from)) return leadMs(planner.stepsTo(index), stepMs);
        const key = `${from}>${index}`;
        if (!this.leads.has(key)) this.leads.set(key, planner.stepsTo(index));
        return leadMs(this.leads.get(key) ?? null, stepMs);
      }
    };
  }
}

function leadMs(steps: number | null, stepMs: number): number | null {
  return steps === null ? null : steps * stepMs;
}
