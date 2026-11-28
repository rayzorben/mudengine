/**
 * What main priced for the Hunting card, kept by what was asked: one answer
 * is every lair and loop for one party in one gear set. An ask still on its
 * way is shared, so an edit that settles twice asks once. The answers are
 * for one realm data; other data starts the keeping over.
 */
import { tuning } from './tuning';
import type { HuntData } from '@shared/huntData';
import {
  hydrate,
  type HuntEvaluateAsk,
  type HuntEvaluated,
  type HuntEvaluateReply,
  type HuntMembers
} from '@shared/huntPlan';

export class PricedSets {
  private data: HuntData | null = null;
  private readonly held = new Map<string, HuntEvaluated>();
  private readonly asking = new Map<string, Promise<HuntEvaluated | null>>();

  constructor(
    private readonly evaluate: (ask: HuntEvaluateAsk) => Promise<HuntEvaluateReply | null>
  ) {}

  /** What an ask is kept under; null for no party to price. */
  static keyOf(members: HuntMembers | null, rounds: number): string | null {
    return members === null ? null : JSON.stringify([members, rounds]);
  }

  /** The answers are for `D` from here on: those for other data are dropped. */
  over(D: HuntData | null): void {
    if (D === this.data) return;
    this.data = D;
    this.held.clear();
    this.asking.clear();
  }

  /** The answer held for a key, or null. */
  get(key: string | null): HuntEvaluated | null {
    return key === null ? null : (this.held.get(key) ?? null);
  }

  /**
   * Main's answer for a party, asked for once however many want it. Null
   * where main answered nothing, or priced over loops the data does not hold.
   */
  price(D: HuntData, members: HuntMembers, rounds: number): Promise<HuntEvaluated | null> {
    const key = JSON.stringify([members, rounds]);
    const had = this.held.get(key);
    if (had !== undefined && D === this.data) return Promise.resolve(had);
    const under = this.asking.get(key);
    if (under !== undefined && D === this.data) return under;
    const asked = this.evaluate({ members, rounds }).then((reply) => {
      const evaluated = reply === null ? null : hydrate(D, reply);
      if (evaluated !== null && D === this.data) {
        for (const oldest of this.held.keys()) {
          if (this.held.size < Math.max(1, tuning().huntPricedKept)) break;
          this.held.delete(oldest);
        }
        this.held.set(key, evaluated);
      }
      return evaluated;
    });
    const settled = asked.finally(() => {
      if (this.asking.get(key) === settled) this.asking.delete(key);
    });
    if (D === this.data) this.asking.set(key, settled);
    return settled;
  }
}
