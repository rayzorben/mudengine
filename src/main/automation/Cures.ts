/**
 * Curing, by a sentence — the other half of `AutoHeal`.
 *
 * A heal is chosen by a number; a cure is chosen by the server saying a
 * condition is on this character, which the tracker keeps as a three-state
 * flag (`CharacterState.afflictions`) set and cleared only by the wire. Four
 * conditions have a cure spell to configure: blindness, poison, disease, and
 * a hold (`freedom`, todo 810), whose success is the hold's own wear-off line
 * (`Spell.cs` prints it on the way out), so no sentence of its own is read.
 *
 * ## Once per onset, then patiently
 *
 * The flag stays `yes` until the server says otherwise, and a cure it answers
 * with nothing leaves the flag exactly there. Casting on every status line
 * while it read `yes` would spend the fight's budget on one spell, so the cast
 * goes out on the *edge* — the flag becoming `yes` — and again only after
 * `RETRY_MS` if the condition is still stated: a cure resisted or under-manaed
 * gets a second chance, and a cure that worked but was never announced does
 * not become a cast every three seconds.
 *
 * `<short>` bare in the `combat` band under the shared `minMana` floor,
 * exactly as a self heal, and for the same reasons: a targetless cast lands
 * on the caster, and the realm's short name is itself the command, never
 * behind `c` (`castWord`).
 *
 * A party member's poison is `PartyCures`', composed in here so the session
 * runs one cure module (todo 80).
 */
import type { CommandQueue } from './CommandQueue';
import { canPayFor, manaAtLeast } from './mana';
import { t } from '../app/i18n';
import type { Block } from '../../shared/blocks';
import type { Affliction, CharacterState } from '../../shared/character';
import { CURES, type Cure } from '../../shared/castOrder';
import type { SpellsConfig } from '../../shared/config';
import {
  cheapestCure,
  CURE_CONDITION,
  gatedCast,
  OPEN_CAST_GATE,
  resolveSpell,
  spellCost,
  stamped,
  type CastGate,
  type ResolvedSpell,
  type SpellTargeting
} from '../../shared/spellcraft';
import { blindCause, cureReach, cureVerdict } from '../../shared/cureReach';
import type { WorldSpell } from '../../shared/world';
import { tuning } from '../app/tuning';
import type { SessionModule } from './Module';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { PartyCures } from './PartyCures';
import type { MemberWord } from '../../shared/remotes';

/** How long a cure that changed nothing is trusted before it is tried again. */
export const RETRY_MS = 30_000;

export class Cures implements SessionModule {
  private lastCastAt = new Map<Cure, number>();
  private previous = new Map<Cure, Affliction>();
  /** The cures derived from the book and said, once each. */
  private saidDerived = new Map<Cure, string>();
  /** The cures said to end nothing up, once an onset (`mayEnd`). */
  private saidCannot = new Set<Cure>();

  constructor(
    private config: SpellsConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly now: () => number = () => Date.now(),
    /**
     * The realm's own row for a spell it names, whole.
     *
     * The entity rather than a projection of it: a caster handed only an
     * abbreviation cannot ask what the cast will cost, and the fix for each
     * new question would be another callback threaded from `SessionManager`.
     * See `resolveSpell`.
     */
    private readonly realmSpell: (name: string) => WorldSpell | null = () => null,
    /** Where a derived cure is said, once (todo 09). */
    private readonly events: { notice?: NoticeSink } = {},
    /** The one heal, blessing or cure a round, asked at the send (`CastRound`). */
    private readonly gate: CastGate = OPEN_CAST_GATE,
    /** The party's poison and holds, after this character's own cures. */
    private readonly party: PartyCures | null = null
  ) {}

  configure(config: SpellsConfig, enabled: boolean): void {
    this.config = config;
    this.enabled = enabled;
    this.party?.configure(config, enabled);
  }

  /** A member's `@wait`, `@held`, `@blind`, `@diseased`, `@poisoned` or `@ok`, for the cure it asks for or ends (`PartyCures`). */
  memberSaid(who: string, word: MemberWord, argument: string | null): void {
    this.party?.memberSaid(who, word, argument);
  }

  /** What the room shows landing on a party member (`PartyCures`). */
  onBlock(block: Block, state: CharacterState): void {
    this.party?.onBlock(block, state);
  }

  reset(): void {
    this.lastCastAt.clear();
    this.previous.clear();
    this.saidDerived.clear();
    this.saidCannot.clear();
    this.party?.reset();
  }

  /**
   * The cheapest spell in the book the realm says cures this affliction —
   * `cureGates`' own reading of the ability rows — cast on the character
   * itself, so never an enemy-targeted spell. Empty where nothing derives; the
   * derivation is said once per cure. Under no switch, as a member's cure is
   * (`PartyCures.reaching`): a character that cured its party's poison from
   * the book waited out its own.
   */
  private derived(state: CharacterState, cure: Cure): string {
    if (state.spellbook === null) return '';
    const notAtAnEnemy = (aim: SpellTargeting): boolean => aim !== 'enemy' && aim !== 'enemies';
    const best = cheapestCure(state.spellbook, this.realmSpell, cure, notAtAnEnemy);
    if (best === null) return '';
    if (this.saidDerived.get(cure) !== best) {
      this.saidDerived.set(cure, best);
      this.events.notice?.(t('automation.cure.derived', { cure, spell: best }), 'cure-self');
    }
    return best;
  }

  /** The cures of `only`, this character's before a member's (`CastOrder` asks for one row's at a time). */
  onCharacter(state: CharacterState, only: readonly Cure[] = CURES): void {
    if (!this.enabled || state.phase !== 'in-game') return;
    this.cureSelf(state, only);
    this.party?.onCharacter(state, only);
  }

  private cureSelf(state: CharacterState, only: readonly Cure[]): void {
    for (const cure of only) {
      const current = state.afflictions[CURE_CONDITION[cure]];
      const before = this.previous.get(cure);
      this.previous.set(cure, current);
      if (current !== 'yes') continue;
      // A cast before this onset was for another one, and says nothing about this.
      if (before !== 'yes') {
        this.lastCastAt.delete(cure);
        this.saidCannot.delete(cure);
      }

      // The box, or the book's own cure.
      const spell = this.config.cures[cure].trim() || this.derived(state, cure);
      if (spell.length === 0) continue;
      if (!manaAtLeast(state, this.config.minMana)) continue;

      const at = this.now();
      const last = this.lastCastAt.get(cure);
      if (last !== undefined && at - last < RETRY_MS) continue;

      const found = resolveSpell(spell, state.spellbook, this.realmSpell);
      if (!this.mayEnd(cure, found, state, last !== undefined)) continue;
      /*
       * A cure that cannot be paid for is not sent, and the onset is not
       * spent on it: the flag stays `yes`, so the cast goes out on the first
       * status line that can pay for it rather than waiting out the retry
       * clock. See `canPayFor`.
       */
      if (!canPayFor(state, spellCost(found))) continue;
      // Spent when the cast leaves, so one held for the round stays due.
      this.queue.enqueue({
        command: found.word,
        priority: 'combat',
        coalesceKey: `cure:${cure}`,
        decision: 'cure-self',
        expiresAt: at + tuning().spells.cureExpiresMs,
        reason: t('automation.cure.reason', { cure }),
        ...gatedCast(this.gate, found.configured, () => stamped(this.lastCastAt, cure, this.now()))
      });
    }
  }

  /**
   * Whether this cure could end what blinds the character, by the realm's rows
   * (`cureReach`, `cureVerdict`, #16), the refusal said once an onset.
   */
  private mayEnd(cure: Cure, found: ResolvedSpell, state: CharacterState, cast: boolean): boolean {
    if (CURE_CONDITION[cure] !== 'blind') return true;
    const { reach, causes } = cureReach(
      found.realm,
      state.buffs,
      this.realmSpell,
      blindCause(tuning().light.ignoreDarkerThan)
    );
    const verdict = cureVerdict(reach, cast);
    if (verdict === 'try') return true;
    if (!this.saidCannot.has(cure)) {
      this.saidCannot.add(cure);
      const said = { spell: found.configured, effects: causes.join(', ') };
      this.events.notice?.(
        verdict === 'not again'
          ? t('automation.cure.notAgain', said)
          : t('automation.cure.cannotEnd', said),
        'cure-self'
      );
    }
    return false;
  }
}
