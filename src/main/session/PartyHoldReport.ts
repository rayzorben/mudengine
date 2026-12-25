/**
 * The party's stop as the window draws it (`PartyHold`): when the party
 * stopped, when each wait began, who was just removed, and nothing said twice.
 * `PartyWait` hands over what it holds after every change, which is every
 * status line while a member is hurt, so only a change is published.
 */
import {
  NO_PARTY_HOLD,
  type PartyHold,
  type PartyRemoved,
  type PartyWaiting
} from '../../shared/partyHold';

/** What `PartyWait` holds now: a wait without the time it began. */
export interface PartyHoldFacts {
  readonly paused: boolean;
  readonly limit: PartyHold['limit'];
  readonly waiting: readonly Omit<PartyWaiting, 'at'>[];
  readonly away: readonly string[];
}

export class PartyHoldReport {
  private last: PartyHold = NO_PARTY_HOLD;

  constructor(
    private readonly publish: (hold: PartyHold) => void,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** The stop as last published. */
  get current(): PartyHold {
    return this.last;
  }

  /** `PartyWait`'s side: the stop and whom it is for. */
  update({ paused, limit, waiting, away }: PartyHoldFacts): void {
    const at = this.now();
    this.change({
      stoppedAt: paused ? (this.last.stoppedAt ?? at) : null,
      limit: paused ? limit : null,
      waiting: (paused ? waiting : []).map((wait) => ({ ...wait, at: this.began(wait) ?? at })),
      away: [...away]
    });
  }

  /** `PartyRemoval`'s side: who can still be taken back. */
  removed(removed: readonly PartyRemoved[]): void {
    this.change({ removed: [...removed] });
  }

  /** When the same wait was first published, or undefined for a new one. */
  private began({ who, why }: Pick<PartyWaiting, 'who' | 'why'>): number | undefined {
    const name = who.toLowerCase();
    return this.last.waiting.find((was) => was.why === why && was.who.toLowerCase() === name)?.at;
  }

  private change(over: Partial<PartyHold>): void {
    const next: PartyHold = { ...this.last, ...over };
    if (JSON.stringify(next) === JSON.stringify(this.last)) return;
    this.last = next;
    this.publish(next);
  }
}
