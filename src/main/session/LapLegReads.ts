/**
 * A lap's leg between two rooms, read without holding this thread: the one
 * kept, or planned here inside the time given, or on the route worker. This
 * thread reads every character's socket, and a 16-stop loop planned on it as
 * the loop started held eleven characters 5.0 s (Soul, 2026-12-28). Two asks
 * for the same leg share one plan. A worker that fails plans the leg here; one
 * that gives no answer in `world.lapPlanWaitMs` is answered for with a
 * sentence, so nothing waits on it for ever.
 * `mudengine-automation` › `parts/loops.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { RoomId, Route } from '../../shared/world';
import type { LapLegOwed, LapLegs } from './Errands';
import type { LegWorker } from './LegReads';

export interface LapLegReadsParts {
  readonly errands: LapLegs;
  /** Absent, every leg is planned here. */
  readonly worker?: LegWorker;
}

export class LapLegReads {
  /** The legs out on the worker, by what each is kept under. */
  private readonly out = new Map<string, Promise<Route | string>>();

  constructor(private readonly parts: LapLegReadsParts) {}

  /**
   * The leg, or why there is none: at once where it is kept or planned inside
   * `ms` of this thread, else once the route worker has planned it.
   */
  leg(from: RoomId, to: RoomId, ms: number): Route | string | Promise<Route | string> {
    const { errands, worker } = this.parts;
    if (worker === undefined) return this.here(from, to);
    const leg = errands.lapLegWithin(from, to, ms);
    if (leg === null) return t('session.loop.noRealmData');
    return 'ask' in leg ? this.handed(leg, worker) : leg;
  }

  /** The leg planned on this thread, however long it takes. */
  private here(from: RoomId, to: RoomId): Route | string {
    const leg = this.parts.errands.lapLegWithin(from, to, Number.POSITIVE_INFINITY);
    return leg === null || 'ask' in leg ? t('session.loop.noRealmData') : leg;
  }

  private handed(owed: LapLegOwed, worker: LegWorker): Route | string | Promise<Route | string> {
    const { from, to } = owed.ask;
    const at = `${owed.key}\u0000${from}>${to}`;
    const out = this.out.get(at);
    if (out !== undefined) return out;
    const planned = worker.plan(owed.ask);
    if (planned === null) return this.here(from, to);
    const began = performance.now();
    const took = (): string => `${Math.round(performance.now() - began)} ms`;
    const leg = `the lap's way from ${from} to ${to}`;
    worker.record(`${leg} takes long to plan: handed to the route worker`);
    const answered = new Promise<Route | string>((resolve) => {
      const waitMs = tuning().world.lapPlanWaitMs;
      const timer = setTimeout(() => {
        worker.record(`${leg} not planned after ${took()}: no answer from the route worker`);
        resolve(t('session.loop.legUnanswered', { seconds: Math.round(waitMs / 1000) }));
      }, waitMs);
      timer.unref?.();
      planned.then(
        ({ answer, on }) => {
          clearTimeout(timer);
          worker.record(`${leg} planned, ${took()}`);
          // At quit nothing was planned, and an empty route is no answer.
          if (on === 'closing') resolve(t('app.route.closing'));
          else resolve(this.parts.errands.lapLegPlanned(owed, answer));
        },
        (error: unknown) => {
          clearTimeout(timer);
          worker.record(`${leg} not planned after ${took()}: ${String(error)}. Planned here.`);
          resolve(this.here(from, to));
        }
      );
    }).finally(() => this.out.delete(at));
    this.out.set(at, answered);
    return answered;
  }
}
