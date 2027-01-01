/**
 * Whether this character knows smash, from seeing it work: `*Combat Engaged*`
 * printed as the answer to an echoed `smash`, and a blow of its own landing in
 * that fight (Soul on themajorbbs, 2026-12-29: `smash pirate ghost`,
 * `*Combat Engaged*`, `You slash pirate ghost for 155 damage!`). The blow names
 * the weapon's verb and never the smash, so the echo is what says whose it is.
 * Kept in the character's record.
 */
import type { SessionModule } from '../automation/Module';
import { ATTACK_ABILITY } from '../../shared/abilities';
import type { Block } from '../../shared/blocks';
import { listedSum, type CharacterState } from '../../shared/character';
import { commandOf } from '../../shared/commands';
import { NO_SMASH_KEPT, type SmashSink } from '../../shared/smashKnown';
import { castLine } from '../../shared/spellcraft';

export class SmashWatch implements SessionModule {
  private store: SmashSink = NO_SMASH_KEPT;
  /** The fight running was engaged by a smash. */
  private smashing = false;
  /** Seen since the last reset: true for the session where the record cannot be written. */
  private seen = false;

  /** `learned` is called once, before the record is written. */
  constructor(private readonly learned: () => void) {}

  useStore(store: SmashSink): void {
    this.store = store;
    this.reset();
  }

  reset(): void {
    this.smashing = false;
    this.seen = false;
  }

  /** Seen to land, or listed by `abil`. */
  knows(state: Pick<CharacterState, 'abilities'>): boolean {
    return this.landed || (listedSum(state.abilities, ATTACK_ABILITY.smash) ?? 0) > 0;
  }

  /** Every block, with the command the realm echoed before it (`answeringAfter`). */
  onBlock({ type, groups }: Pick<Block, 'type' | 'groups'>, answering: string | null): void {
    if (type === 'combat-status') {
      const engaged = groups['status'] === 'Engaged';
      this.smashing = engaged && answering !== null && commandOf(answering) === 'Smash';
      return;
    }
    if (type !== 'user-hits' || !this.smashing || this.landed) return;
    if (groups['attacker'] !== 'You' || castLine(groups['line']) !== null) return;
    this.learned();
    this.seen = true;
    this.store.rememberSmash();
  }

  private get landed(): boolean {
    return this.seen || this.store.recallSmash();
  }
}
