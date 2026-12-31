/**
 * A lap's steps from where the character stands through its stops, read as a
 * loop the player asked for starts: the start checks them for what the party
 * must carry. Where every leg is kept or quick the steps are answered at
 * once. Where one takes long it goes to the route worker (`LapLegReads`) and
 * the start waits: a notice says so, Stop or another movement lets it go, a
 * second ask replaces the first, and a wait past `world.lapPlanWaitMs` ends
 * said. The legs between the stops are kept for the lap's own checks
 * (`Errands.standsOnLeg`, the light bought ahead).
 * `mudengine-automation` › `parts/loops.md`.
 */
import { t } from '../app/i18n';
import { nextTurn } from '../app/nextTurn';
import { tuning } from '../app/tuning';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { RoomId, Route, RouteStep } from '../../shared/world';
import type { LapLegReads } from './LapLegReads';

/** A lap as its start is planned. */
export interface LapAsked {
  /** The loop's name, for what is said. */
  name: string;
  /** Its stops in file order. */
  stops: readonly RoomId[];
  /** The legs it walks after them (back to the first stop, or back down a bounce), kept and not waited for. */
  after: ReadonlyArray<readonly [RoomId, RoomId]>;
}

/** The steps through every stop, or null where a leg has no way. */
export type LapWay = RouteStep[] | null;

export interface LapStartPlanParts {
  readonly legs: Pick<LapLegReads, 'leg'>;
  /** The room stood in; null while it is not known. */
  here(): RoomId | null;
  readonly notice: NoticeSink;
}

interface Hold {
  readonly loop: string;
  readonly timer: NodeJS.Timeout;
}

/** How often a start is planned again because the character moved meanwhile, before it is refused. */
const MOVED_TRIES = 3;

const KIND = 'loop-advance';

export class LapStartPlan {
  private hold: Hold | null = null;
  /** Moves on at `reset` and `dispose`: legs kept for later stop being asked. */
  private epoch = 0;

  constructor(private readonly parts: LapStartPlanParts) {}

  /** Whether a loop's start waits for its steps. */
  get holding(): boolean {
    return this.hold !== null;
  }

  /**
   * The lap's steps from here, or `planning`: then `go` is handed them once
   * they are planned, unless the wait is let go first.
   */
  ask(lap: LapAsked, go: (way: LapWay) => void, tries = 0): LapWay | 'planning' {
    this.letGo(t('session.loop.stoppedForLoop'));
    const from = this.parts.here();
    if (from === null) return null;
    const pairs = legsThrough(from, lap.stops);
    const spendBy = performance.now() + tuning().world.routeReadMainMs;
    const steps: RouteStep[] = [];
    for (const [index, [a, b]] of pairs.entries()) {
      const leg = this.parts.legs.leg(a, b, Math.max(0, spendBy - performance.now()));
      if (leg instanceof Promise) {
        this.wait(lap, go, tries, from, { pairs, index, steps, first: leg });
        return 'planning';
      }
      const way = offered(leg);
      if (way === null) return null;
      steps.push(...way);
    }
    void this.keepAfter(lap.after);
    return steps;
  }

  /**
   * Another movement, a Stop or a death took the place of the loop whose
   * start waits: it is not started, said with `reason`.
   */
  letGo(reason: string): void {
    const hold = this.release();
    if (hold === null) return;
    this.parts.notice(t('session.loop.planLetGo', { loopName: hold.loop, reason }), KIND);
  }

  reset(): void {
    this.epoch += 1;
    this.letGo(t('session.walk.stoppedConnectionClosed'));
  }

  dispose(): void {
    this.epoch += 1;
    this.release();
  }

  private release(): Hold | null {
    const hold = this.hold;
    this.hold = null;
    if (hold !== null) clearTimeout(hold.timer);
    return hold;
  }

  private wait(
    lap: LapAsked,
    go: (way: LapWay) => void,
    tries: number,
    from: RoomId,
    rest: Rest
  ): void {
    const waitMs = tuning().world.lapPlanWaitMs;
    const timer = setTimeout(() => {
      if (this.hold !== hold) return;
      this.release();
      const seconds = Math.round(waitMs / 1000);
      this.parts.notice(t('session.loop.planOverdue', { loopName: lap.name, seconds }), KIND);
    }, waitMs);
    timer.unref?.();
    const hold: Hold = { loop: lap.name, timer };
    this.hold = hold;
    if (tries === 0) this.parts.notice(t('session.loop.planning', { loopName: lap.name }), KIND);
    void this.planned(hold, rest).then((way) => {
      // Let go, replaced or overdue meanwhile: this plan starts nothing.
      if (way === undefined || this.hold !== hold) return;
      this.release();
      if (this.parts.here() === from) {
        void this.keepAfter(lap.after);
        go(way);
        return;
      }
      // The steps were planned from a room since left: planned again from here.
      if (tries + 1 >= MOVED_TRIES) {
        this.parts.notice(t('session.loop.planMoved', { loopName: lap.name }), KIND);
        return;
      }
      const again = this.ask(lap, go, tries + 1);
      if (again !== 'planning') go(again);
    });
  }

  /** The rest of the legs, a turn of the event loop between two; undefined once the wait is over. */
  private async planned(hold: Hold, rest: Rest): Promise<LapWay | undefined> {
    const { pairs, steps } = rest;
    let leg = await rest.first;
    for (let index = rest.index; ;) {
      if (this.hold !== hold) return undefined;
      const way = offered(leg);
      if (way === null) return null;
      steps.push(...way);
      index += 1;
      const next = pairs[index];
      if (next === undefined) return steps;
      await nextTurn();
      if (this.hold !== hold) return undefined;
      leg = await this.parts.legs.leg(next[0], next[1], tuning().world.routeReadMainMs);
    }
  }

  /** The legs the lap walks after its stops, planned a turn each so `Errands` keeps them. */
  private async keepAfter(pairs: LapAsked['after']): Promise<void> {
    const epoch = this.epoch;
    for (const [from, to] of pairs) {
      await nextTurn();
      if (this.epoch !== epoch) return;
      await this.parts.legs.leg(from, to, tuning().world.routeReadMainMs);
    }
  }
}

/** Where a start's plan had got to when a leg went to the route worker. */
interface Rest {
  pairs: ReadonlyArray<readonly [RoomId, RoomId]>;
  index: number;
  steps: RouteStep[];
  first: Promise<Route | string>;
}

/** The legs from `from` through `stops` in order, a stop stood in already left out. */
function legsThrough(from: RoomId, stops: readonly RoomId[]): Array<readonly [RoomId, RoomId]> {
  const pairs: Array<readonly [RoomId, RoomId]> = [];
  let at = from;
  for (const to of stops) {
    if (to === at) continue;
    pairs.push([at, to]);
    at = to;
  }
  return pairs;
}

/**
 * A leg's steps; one refused for what it wants fetched first counts as the
 * way it offers (`Route.unlocks`, as `Errands.legsThrough` reads one). Null
 * where there is no way.
 */
function offered(leg: Route | string): readonly RouteStep[] | null {
  if (typeof leg === 'string') return null;
  return leg.blocked ? (leg.unlocks?.steps ?? null) : leg.steps;
}
