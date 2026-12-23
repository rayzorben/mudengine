/**
 * Whether `@blind` is worth saying, by the realm's rows (GitHub #28): the
 * cure it brings ends a cause only where the cause carries `BlindUser`
 * (`blindAskReach`), and the call is the self cure's (`cureVerdict`, #16).
 * The refusal is said once an onset, and again if its reason changes.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';
import { blindAskReach, cureVerdict, type CureVerdict } from '../../shared/cureReach';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { WorldSpell } from '../../shared/world';

export interface BlindAskEvents {
  notice?: NoticeSink;
  /** The realm's own row for a spell it names. */
  realmSpell?(name: string): WorldSpell | null;
}

export class BlindAsk {
  /** When this blindness began, as this module first saw it; null while not blind. */
  private onsetAt: number | null = null;
  /** The refusal said this onset, if any. */
  private said: CureVerdict | null = null;

  constructor(private readonly events: BlindAskEvents) {}

  reset(): void {
    this.onsetAt = null;
    this.said = null;
  }

  /** Whether to ask now, `blind` being the need and `lastAskAt` when `@blind` last went. */
  allows(state: CharacterState, blind: boolean, lastAskAt: number | null): boolean {
    if (!blind) {
      this.reset();
      return false;
    }
    if (this.onsetAt === null) this.onsetAt = Date.now();
    const { reach, causes } = blindAskReach(
      state.buffs,
      (name) => this.events.realmSpell?.(name) ?? null,
      tuning().light.ignoreDarkerThan
    );
    const verdict = cureVerdict(reach, lastAskAt !== null && lastAskAt >= this.onsetAt);
    if (verdict === 'try') return true;
    if (this.said !== verdict) {
      this.said = verdict;
      const effects = causes.join(', ');
      this.events.notice?.(
        verdict === 'not again'
          ? t('automation.remotes.notAskingBlindAgain', { effects })
          : t('automation.remotes.notAskingBlind', { effects }),
        'party-ask-cure'
      );
    }
    return false;
  }
}
