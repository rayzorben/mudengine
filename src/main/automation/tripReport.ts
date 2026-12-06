/**
 * What a walking trip the player asked for says when it will not start or
 * ends (`ShopCatalog`, `HouseSort`): the sentence in the console under the
 * trip's decision kind, and the decision traced, acted or refused. Each trip
 * keeps its own words for every way it ends and every refusal
 * (`tripGuards.ts`), a record over each closed union so a new kind is a
 * compile error until every trip has words for it.
 */
import type { TripEnd, TripRefusal } from './tripGuards';
import type { SafetyDecision } from '../../shared/automation';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';

/** A trip's sentence for each way `tripEndedBy` ends it and each `tripRefusal`. */
export interface TripWords {
  ended: Readonly<Record<TripEnd, string>>;
  refused: Readonly<Record<TripRefusal, string>>;
}

export interface TripReportEvents {
  notice?: NoticeSink;
  decided?(decision: SafetyDecision): void;
}

export class TripReport {
  constructor(
    private readonly events: TripReportEvents,
    /** The decision's action, as the trace names it. */
    private readonly action: string,
    private readonly kind: DecisionKind,
    /** Why the trip runs at all, as the trace says it. */
    private readonly because: () => string,
    private readonly now: () => number
  ) {}

  /** A sentence along the way. */
  say(sentence: string): void {
    this.events.notice?.(sentence, this.kind);
  }

  /** Started, or over: the sentence said and the decision traced. */
  decided(sentence: string | null, acted: boolean): void {
    if (sentence !== null) this.say(sentence);
    this.events.decided?.({ at: this.now(), action: this.action, because: this.because(), acted });
  }

  /** Will not start: the sentence said and traced as refused. */
  refused(sentence: string): void {
    this.say(sentence);
    this.events.decided?.({
      at: this.now(),
      action: this.action,
      because: this.because(),
      acted: false,
      refused: sentence
    });
  }
}
