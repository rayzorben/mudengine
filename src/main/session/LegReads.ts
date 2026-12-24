/**
 * A lap's leg, planned off this thread where it takes long. This thread reads
 * every character's socket: Cretin's leg to a room only a log raft reaches held
 * it 32.7 s after a restart, with nine other characters behind it (2026-12-24).
 * A leg gets `world.routeReadMainMs` here, as the route panel's read does; past
 * that it goes to the route worker (`planRouteRead`) and the lap, told it is
 * being planned, asks again a beat later. An answer is for the character as it
 * stood when asked (`Errands.legKeyNow`): moved, richer or a level up, or not
 * back for `world.refusedLegMs`, the leg is asked afresh.
 * `mudengine-automation` › `parts/loops.md`.
 */
import { tuning } from '../app/tuning';
import type { LegPlanning } from '../automation/LoopRunner';
import type { RouteReadPlanned } from '../world/LapPlanner';
import type { RouteReadAnswer, RouteReadAsk } from '../world/routeRead';
import type { WalkKind } from '../../shared/walk';
import type { RoomId, Route } from '../../shared/world';
import type { Errands, PlanOptions } from './Errands';

/** The route worker as a session reaches it. */
export interface LegWorker {
  /** Plans one ask; null where there is no worker or no realm. */
  plan(ask: RouteReadAsk): Promise<RouteReadPlanned> | null;
  /** Into the character's activity record: which leg left this thread, and how long it took. */
  record(message: string): void;
}

export interface LegReadsParts {
  readonly errands: Pick<
    Errands,
    'legWithin' | 'legKeyNow' | 'legReadAsk' | 'legReadDone' | 'planFromHere'
  >;
  /** Absent, every leg is planned here. */
  readonly worker?: LegWorker;
}

/** A lap going by its refills asks for every stop's walk at once; past this many the oldest is let go. */
const ASKED = 64;

/** The worker's answer: null while it plans, `failed` where it never came. */
interface Asked {
  answer: RouteReadAnswer | 'failed' | null;
  /** When the answer came, epoch ms. */
  at: number;
  /** What the lap is told until then. */
  readonly planning: LegPlanning;
}

export class LegReads {
  private readonly asked = new Map<string, Asked>();

  constructor(private readonly parts: LegReadsParts) {}

  /** The leg from here to `to`, why there is none, or that it is being planned. */
  leg(to: RoomId, options: PlanOptions, kind: WalkKind): Route | string | LegPlanning {
    const { errands, worker } = this.parts;
    const here = (): Route | string => errands.planFromHere(to, options, kind);
    if (worker === undefined) return here();
    // The key is only made for a leg that took long, or with one still waited for.
    const asked =
      this.asked.size === 0 ? undefined : this.asked.get(errands.legKeyNow(to, options, kind));
    if (asked?.answer === null) return asked.planning;
    const answer = asked === undefined ? undefined : this.taken(asked);
    if (answer === 'failed') return here();
    if (answer !== undefined) return errands.legReadDone(answer, to, options, kind);
    const quick = errands.legWithin(tuning().world.routeReadMainMs, to, options, kind);
    if (quick !== null) return quick;
    const ask = errands.legReadAsk(to, options, kind);
    const planned = ask === null ? null : worker.plan(ask);
    if (planned === null) return here();
    return this.wait(errands.legKeyNow(to, options, kind), to, planned, worker);
  }

  /** An answer, spent as it is read; undefined for one nobody came back for in time. */
  private taken(asked: Asked): RouteReadAnswer | 'failed' | undefined {
    for (const [key, each] of this.asked) if (each === asked) this.asked.delete(key);
    const late = Date.now() - asked.at >= tuning().world.refusedLegMs;
    return late ? undefined : (asked.answer ?? undefined);
  }

  private wait(
    key: string,
    to: RoomId,
    planned: Promise<RouteReadPlanned>,
    worker: LegWorker
  ): LegPlanning {
    const steps = planned.then(
      ({ answer: { route } }) => (route.blocked ? null : route.steps.length),
      () => undefined
    );
    const asked: Asked = { answer: null, at: 0, planning: { planning: true, steps } };
    this.asked.set(key, asked);
    const oldest = this.asked.keys().next();
    if (this.asked.size > ASKED && oldest.done !== true) this.asked.delete(oldest.value);
    const began = performance.now();
    worker.record(`the loop's way to ${to} takes long to plan: handed to the route worker`);
    const took = (): string => `${Math.round(performance.now() - began)} ms`;
    planned.then(
      ({ answer }) => {
        asked.answer = answer;
        asked.at = Date.now();
        worker.record(`the loop's way to ${to} planned, ${took()}`);
      },
      (error: unknown) => {
        asked.answer = 'failed';
        asked.at = Date.now();
        worker.record(`the loop's way to ${to} not planned after ${took()}: ${String(error)}`);
      }
    );
    return asked.planning;
  }
}
