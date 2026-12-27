/**
 * A running lap's leg into or out of a stop with a clock, held while what it
 * needs is fetched (the user, 2026-12-27: Rayzor's necromancer every two hours,
 * a potion of levitation and a log raft used up on each trip). Such a leg was
 * skipped, the ring walked on, and `LoopRetry` fetches only for a lap that has
 * stopped. This character's own items first, then the party's; the leg is
 * planned again once each trip ends, at most `loop.legFetchTries` trips a leg.
 * `mudengine-automation` › `parts/loops.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { LapCollect } from '../automation/LoopRetry';
import type { LegNeeds } from '../automation/LoopRunner';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { RoomId, Route } from '../../shared/world';
import type { OutfitVerdict } from './StopperOutfit';

export interface LegFetchPorts {
  /** Fetches what a refused leg's offered way wants (`lapFetch`). */
  collect(leg: Route, to: RoomId): LapCollect;
  /** Gets every member led along a walkable leg what it asks of each of them; `afresh`, whatever they said before. */
  outfitParty(leg: Route, to: RoomId, afresh: boolean): OutfitVerdict;
  /** Whether a trip has the character, those two's or another begun meanwhile. */
  collecting(): boolean;
  /** Holds the lap for the trip, and gives it back (`LoopRunner.noteErrand`). */
  hold(): void;
  release(): void;
  notice: NoticeSink;
}

export class LegFetch {
  private holding = false;
  /**
   * The leg to `to`: the trips made since it was last walked, and whether the
   * party has been asked for it. Kept while it is walked, since a fight on the
   * way plans it again, and forgotten with the next leg or when it is given up.
   */
  private leg: { to: RoomId; made: number; asked: boolean } | null = null;

  constructor(private readonly ports: LegFetchPorts) {}

  /** Whether a trip has the lap, so another errand ending does not walk it on. */
  get busy(): boolean {
    return this.holding;
  }

  /** `LoopEvents.legNeeds`: whether the leg may be walked, waits for a trip, or is given up. */
  needs(leg: Route, to: RoomId): LegNeeds {
    // Held again: a lap the party's wait stopped and walked on meanwhile let go of the errand.
    if (this.holding) return this.held();
    if (this.leg?.to !== to) this.leg = { to, made: 0, asked: false };
    const at = this.leg;
    if (at.made >= tuning().loop.legFetchTries) {
      this.leg = null;
      const tries = tuning().loop.legFetchTries;
      return { kind: 'refused', why: t('automation.loops.fetchesSpent', { tries }) };
    }
    // Held before a trip starts: its first walk stops a running lap that is not (`Travel.walkLegTo`).
    this.holding = true;
    const needs = leg.blocked ? this.own(leg, to) : this.party(leg, to, !at.asked);
    if (needs.kind !== 'held') {
      this.holding = false;
      // A shop trip refused at its start took the errand and could not give it back while held here.
      this.ports.release();
    }
    if (!leg.blocked) at.asked = true;
    at.made = needs.kind === 'held' ? at.made + 1 : 0;
    if (needs.kind === 'refused') this.leg = null;
    return needs;
  }

  /** Each state: the trip over, however it ended, the lap plans the leg again. */
  onCharacter(): void {
    if (!this.holding || this.ports.collecting()) return;
    this.holding = false;
    this.ports.release();
  }

  /** The lap was replaced or its connection reset: nothing is held for it. */
  reset(): void {
    this.holding = false;
    this.leg = null;
  }

  private own(leg: Route, to: RoomId): LegNeeds {
    const collect = this.ports.collect(leg, to);
    switch (collect.kind) {
      case 'nothing':
        return { kind: 'go' };
      case 'refused':
        return collect;
      case 'collecting':
        this.ports.notice(t('automation.loops.fetching', { items: collect.items }), 'loop-fetch');
        return this.held();
      default: {
        const never: never = collect;
        return never;
      }
    }
  }

  private party(leg: Route, to: RoomId, afresh: boolean): LegNeeds {
    const outfitted = this.ports.outfitParty(leg, to, afresh);
    return outfitted.kind === 'held' ? this.held() : outfitted;
  }

  private held(): LegNeeds {
    this.ports.hold();
    return { kind: 'held' };
  }
}
