/**
 * Refusals that took long to plan, kept until something they rest on changes.
 * To say that everywhere a log raft is sold is out of reach, the planner
 * searches the realm once for each source, 2 s a leg on the hosted client; a
 * loop's two stops and a quest's retry every 20 s each asked again from the
 * same room with the same pack (Cretin, 2026-12-24). The key is the room, the
 * goal, how it was asked, what the character can pass and what is carried
 * (`Errands.legKey`); `tuning.world.refusedLegMs` bounds what no key names, a
 * fight's odds or a shop's stock. A way found is never kept.
 */
import { tuning } from '../app/tuning';
import type { Route } from '../../shared/world';

/** The oldest go past this many: a lap's stops, asked from one room. */
const KEPT = 32;

export class RefusedLegs {
  private readonly legs = new Map<string, { leg: Route; until: number }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** A new connection, which may be to another realm. */
  clear(): void {
    this.legs.clear();
  }

  /** The refusal kept under `key`, or null. The key is only made where anything is kept. */
  get(key: () => string): Route | null {
    if (this.legs.size === 0) return null;
    const at = this.now();
    for (const [kept, { until }] of this.legs) if (at >= until) this.legs.delete(kept);
    return this.legs.size === 0 ? null : (this.legs.get(key())?.leg ?? null);
  }

  /** Keeps `leg` where it is a refusal that took `world.routeReadMainMs` or more to plan. */
  keep(key: () => string, leg: Route | string, tookMs: number): void {
    const { routeReadMainMs, refusedLegMs } = tuning().world;
    if (typeof leg === 'string' || !leg.blocked || tookMs < routeReadMainMs) return;
    this.legs.set(key(), { leg, until: this.now() + refusedLegMs });
    const oldest = this.legs.keys().next();
    if (this.legs.size > KEPT && oldest.done !== true) this.legs.delete(oldest.value);
  }
}
