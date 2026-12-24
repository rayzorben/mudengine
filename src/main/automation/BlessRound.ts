/**
 * A blessing in a fight goes in the off-round (the user, 2026-11-21). The
 * cast ends the attack (`*Combat Off*`) and the attack is sent again behind
 * it, so one sent just before a round can leave that attack late for the
 * round. In a fight the cast waits for the round's blows and goes in the
 * first `spells.blessOffRoundShare` of the round after them (`blessGoesNow`).
 * A swap that puts a bless item on for its `use` starts only in that stretch,
 * out of a fight too (`swapGoes`; the user, 2026-12-24). Neither is timed
 * before a round is seen. See `mudengine-automation` › parts/recovery.md ›
 * *A blessing in a fight goes in the off-round*.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SafetyDecision } from '../../shared/automation';
import { blessGoesNow } from '../../shared/roundTiming';
import type { CastGate } from '../../shared/spellcraft';
import type { RoundClock } from './RoundClock';

export interface BlessRoundEvents {
  /** A blessing or a swap held for the round, each said once a round. */
  decided?(decision: SafetyDecision): void;
}

export class BlessRound implements CastGate {
  /** The round each hold was last said for, so it is said once for each round waited for. */
  private readonly saidFor = new Map<string, number>();

  constructor(
    /** The one heal, blessing or cure a round (`CastRound`), asked once the round allows. */
    private readonly inner: CastGate,
    private readonly rounds: Pick<RoundClock, 'next'>,
    /** A fight running or asked for (`fightHere`). */
    private readonly fighting: () => boolean,
    private readonly events: BlessRoundEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  mayCast(spell: string): boolean {
    return !this.held(spell) && this.inner.mayCast(spell);
  }

  noteCast(spell: string, refund: (() => void) | null): void {
    this.inner.noteCast(spell, refund);
  }

  noteFumbled(): void {
    this.inner.noteFumbled();
  }

  /** Whether a swap for `item`'s `use` may start now, in a fight or out. */
  swapGoes(item: string): boolean {
    return !this.late(item, t('automation.blessRound.swapHeld'));
  }

  private held(spell: string): boolean {
    return this.fighting() && this.late(spell, t('automation.blessRound.held'));
  }

  /** Whether the off-round is over, which `refused` says of `because`. */
  private late(because: string, refused: string): boolean {
    const now = this.now();
    const next = this.rounds.next(now);
    if (!next.known) return false;
    const share = tuning().spells.blessOffRoundShare;
    if (blessGoesNow(now - next.seenAt, next.at - now, next.periodMs, share)) return false;
    if (this.saidFor.get(refused) !== next.at) {
      this.saidFor.set(refused, next.at);
      this.events.decided?.({ at: now, action: 'cast', because, acted: false, refused });
    }
    return true;
  }
}
