/**
 * What Goes First (Ray, 2027-01-02): the one cast a round offered in the
 * player's order. Heals, then cures, then bless spells was fixed, so a heal
 * for a few points held a cure up: 67 of Rayzor's 194 poisonings on OCI.
 *
 * A heal under the emergency line is offered before every row; then each row
 * in turn, the queue keeping that order and `CastRound` dropping what comes
 * after the one that went. A row whose cast waits (a blessing for its half of
 * the round) leaves the round to the next. Every row is asked on every line,
 * since the cures and the blessings keep their own books. See
 * `mudengine-automation` › parts/recovery.md.
 */
import { t } from '../app/i18n';
import {
  curesOf,
  emergencyLine,
  type CastOrderSettings,
  type Cure,
  type EmergencyLine
} from '../../shared/castOrder';
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { HealAim } from '../../shared/spellchoice';
import { CURE_CONDITION } from '../../shared/spellcraft';
import type { EmergencyHeal } from './AutoHeal';
import type { BlessStanding } from './Blessings';
import type { SessionModule } from './Module';

export interface CastOrderParts {
  readonly heal: {
    emergency(state: CharacterState, line: EmergencyLine): EmergencyHeal;
    onCharacter(state: CharacterState): void;
    /** This character's ordinary heal is wanted now. */
    selfHealWanted(state: CharacterState): boolean;
    memberHealWanted(state: CharacterState): boolean;
  };
  readonly cures: { onCharacter(state: CharacterState, only: readonly Cure[]): void };
  readonly blessings: { onCharacter(state: CharacterState, standing: BlessStanding): void };
  /** What a bad round from the monsters here takes; null with no fight, or none worked out. */
  badRound(): number | null;
  readonly notice?: NoticeSink;
}

export class CastOrder implements SessionModule {
  /** Whose emergency heals were said; forgotten once nobody is under the line. */
  private readonly said = new Set<HealAim>();

  constructor(
    private settings: CastOrderSettings,
    private readonly parts: CastOrderParts
  ) {}

  configure(settings: CastOrderSettings): void {
    this.settings = settings;
  }

  reset(): void {
    this.said.clear();
  }

  onCharacter(state: CharacterState): void {
    const urgent = this.emergency(state);
    for (const row of this.settings.castOrder) {
      switch (row) {
        case 'heal':
          // The emergency heal is this round's, and two choices a line would be said by turns.
          if (!urgent) this.parts.heal.onCharacter(state);
          break;
        case 'blessings':
          this.parts.blessings.onCharacter(state, urgent ? 'behind' : this.blessStanding(state));
          break;
        case 'cures':
        case 'blindness':
        case 'poison':
        case 'disease':
        case 'freedom':
          this.parts.cures.onCharacter(state, curesOf(row, this.settings.castOrder));
          break;
        default: {
          const unreachable: never = row;
          return unreachable;
        }
      }
    }
  }

  /**
   * Where the bless spells stand now: `ahead` of a cast that is wanted, which
   * would pass them in the queue, or `behind` a wanted heal, which their own
   * clock would take the round from.
   */
  private blessStanding(state: CharacterState): BlessStanding {
    const { castOrder } = this.settings;
    const at = castOrder.indexOf('blessings');
    const healWanted =
      this.parts.heal.selfHealWanted(state) || this.parts.heal.memberHealWanted(state);
    if (healWanted && castOrder.indexOf('heal') < at) return 'behind';
    const cureAfter = castOrder
      .slice(at)
      .flatMap((row) => curesOf(row, castOrder))
      .some((cure) => state.afflictions[CURE_CONDITION[cure]] === 'yes');
    return healWanted || cureAfter ? 'ahead' : 'free';
  }

  private emergency(state: CharacterState): boolean {
    // The fight is read only for a character who wants a heal at all.
    const bad = this.parts.heal.selfHealWanted(state) ? this.parts.badRound() : null;
    const line = emergencyLine(this.settings, bad, state.vitals.hpMax);
    const found = this.parts.heal.emergency(state, line);
    if (found === 'none') this.said.clear();
    if (found === 'none' || found === 'waiting') return false;
    if (!this.said.has(found)) this.say(found, line, state.vitals.hpMax);
    this.said.add(found);
    return true;
  }

  private say(aim: HealAim, line: EmergencyLine, hpMax: number | null): void {
    const message =
      aim === 'party'
        ? t('automation.castOrder.emergencyParty', { percent: Math.round(line.party * 100) })
        : line.fromFight && hpMax !== null
          ? t('automation.castOrder.emergencyRounds', {
              hp: Math.round(line.self * hpMax),
              rounds: this.settings.emergencyRounds
            })
          : t('automation.castOrder.emergencyBelow', { percent: Math.round(line.self * 100) });
    this.parts.notice?.(message, 'emergency-heal');
  }
}
