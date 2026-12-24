/**
 * Cast Until's reading (`BlessingConfig.until`, `src/shared/castUntil.ts`):
 * whether the bless spell a self row keeps up rolled the figure the row asks
 * for, read off the `abil` list's Spell effects section.
 *
 * A cast is judged only by a reading taken after it was sent, so the one
 * ability is asked (`abil 145`) once behind each cast and the row waits for
 * the answer; an ask left unanswered is made of the whole `abil` list from
 * then on. `Blessings` owns the casting and asks here whether a row's roll is
 * short. A realm with no `abil` never answers, and the row is then cast once
 * like any other.
 * See `mudengine-automation` > `parts/recovery.md`.
 */
import type { CommandQueue } from './CommandQueue';
import { manaAtLeast } from './mana';
import { REFRESH } from './staleness';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { listedAbilityName } from '../../shared/abilities';
import type { BlessingConfig } from '../../shared/blessings';
import {
  abilityAsk,
  mostRolled,
  readsAbility,
  spellEffectAt,
  spellEffectSum,
  type CastUntil
} from '../../shared/castUntil';
import type { ActiveBuff, CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { WorldSpell } from '../../shared/world';

/** What the last list says of a row's roll: `unread` until a list newer than the cast arrives. */
export type Roll = 'met' | 'short' | 'unread';

export interface RollReadingDeps {
  readonly now: () => number;
  readonly notice: NoticeSink | null;
  readonly realmSpell: (name: string) => WorldSpell | null;
}

/** The server's word for an ability where this client knows it, else its number. */
function abilityWord(id: number, listing: CharacterState['abilities']): string {
  return listedAbilityName(id, listing) ?? `#${id}`;
}

export class RollReading {
  /** When each row's cast last left (`clockKey` → epoch ms): a list older than this says nothing of it. */
  private readonly sentAt = new Map<string, number>();
  /** When the roll was last asked for each row. */
  private readonly askedAt = new Map<string, number>();
  /**
   * One `abil <id>` went a `blessRetryMs` with nothing read, so the whole list
   * is asked for the rest of the session. The short form is captured on
   * Paradigm alone, with no figure under zero, and a row this client cannot
   * read would otherwise hold a bad roll for as long as the spell lasts.
   */
  private wholeList = false;
  /** What was last said of each row, so a result is said once. */
  private readonly said = new Map<string, string>();
  /** The realm refused `abil` as a word it does not have. */
  private noList = false;

  constructor(
    private readonly queue: Pick<CommandQueue, 'offer'>,
    private readonly deps: RollReadingDeps
  ) {}

  reset(): void {
    this.sentAt.clear();
    this.askedAt.clear();
    this.said.clear();
    this.wholeList = false;
    this.noList = false;
  }

  /** When the row's cast last left, 0 for never. */
  lastSent(key: string): number {
    return this.sentAt.get(key) ?? 0;
  }

  /** The row's cast left: the next list is its answer. Returns what takes that back. */
  castSent(key: string, at: number): () => void {
    const before = { sent: this.sentAt.get(key), asked: this.askedAt.get(key) };
    this.sentAt.set(key, at);
    this.askedAt.delete(key);
    return () => {
      if (this.sentAt.get(key) !== at) return;
      if (before.sent === undefined) this.sentAt.delete(key);
      else this.sentAt.set(key, before.sent);
      if (before.asked !== undefined) this.askedAt.set(key, before.asked);
    };
  }

  /** What the list says of the spell a row has up. A row with nothing to read (`readsAbility`) is always met. */
  roll(entry: BlessingConfig, key: string, held: ActiveBuff, state: CharacterState): Roll {
    const until = entry.until;
    if (until === undefined || !readsAbility(until)) return 'met';
    const list = state.abilities;
    if (list === null) return 'unread';
    if (spellEffectAt(list, until.ability) <= Math.max(held.appliedAt, this.lastSent(key))) {
      return 'unread';
    }
    const value = spellEffectSum(list, until.ability);
    if (value === null) return 'unread';
    return value >= until.atLeast ? 'met' : 'short';
  }

  /**
   * Whether the row asks for more than its spell gives at this level, by the
   * world data. Such a row is not cast: every cast would be cast again.
   * Unknown (no level, no realm row) is in reach.
   */
  outOfReach(entry: BlessingConfig, state: CharacterState): boolean {
    const most = this.most(entry, state);
    return most !== null && entry.until !== undefined && entry.until.atLeast > most;
  }

  private most(entry: BlessingConfig, state: CharacterState): number | null {
    const until = entry.until;
    if (until === undefined || !readsAbility(until)) return null;
    return mostRolled(this.deps.realmSpell(entry.spell), until.ability, state.progress.level);
  }

  /**
   * One pass over a row with `until`: asks for the roll where the cast has no
   * reading behind it yet, and says each result once. `mayAsk` is false in a
   * fight the row is not cast in.
   */
  attend(
    entry: BlessingConfig,
    key: string,
    held: ActiveBuff | undefined,
    state: CharacterState,
    mayAsk: boolean
  ): void {
    const until = entry.until;
    if (until === undefined || !readsAbility(until)) return;
    const words = {
      spell: entry.spell,
      ability: abilityWord(until.ability, state.abilities),
      wanted: until.atLeast
    };
    const most = this.most(entry, state);
    if (most !== null && until.atLeast > most) {
      this.say(key, 'reach', t('automation.blessing.rollOutOfReach', { ...words, most }));
      return;
    }
    if (held === undefined) return;
    const roll = this.roll(entry, key, held, state);
    if (roll === 'unread') {
      if (mayAsk) this.ask(entry, until, key, Math.max(held.appliedAt, this.lastSent(key)));
      return;
    }
    const list = state.abilities;
    const at = list === null ? 0 : spellEffectAt(list, until.ability);
    const value = spellEffectSum(state.abilities, until.ability) ?? 0;
    if (roll === 'met') {
      // Once a cast, not once a list: a later `abil` says the same of the same roll.
      const cast = Math.max(held.appliedAt, this.lastSent(key));
      this.say(key, `met:${cast}`, t('automation.blessing.rollMet', { ...words, value }));
    } else if (manaAtLeast(state, entry.minMana)) {
      this.say(key, `short:${at}`, t('automation.blessing.rollShort', { ...words, value }));
    } else {
      const floor = Math.round(entry.minMana * 100);
      this.say(
        key,
        `mana:${at}`,
        t('automation.blessing.rollWaitsMana', { ...words, value, floor })
      );
    }
  }

  /** Asks for the roll of the cast that landed or left at `cast`, once a `blessRetryMs`. */
  private ask(entry: BlessingConfig, until: CastUntil, key: string, cast: number): void {
    if (this.noList) return;
    const now = this.deps.now();
    const asked = this.askedAt.get(key);
    if (asked !== undefined && now - asked < tuning().spells.blessRetryMs) return;
    const command = abilityAsk(until.ability);
    // Asked behind this cast already and still unread: the short form was not answered.
    if (asked !== undefined && asked > cast && !this.wholeList) {
      this.wholeList = true;
      this.deps.notice?.(
        t('automation.blessing.rollWholeList', { spell: entry.spell, command }),
        'bless'
      );
    }
    const intent = this.wholeList
      ? REFRESH.abilities
      : { command, coalesceKey: `probe:${command}` };
    const offered = this.queue.offer({
      ...intent,
      priority: 'probe',
      decision: 'bless',
      expiresAt: now + tuning().spells.buffExpiresMs,
      reason: t('automation.blessing.rollAsk', { spell: entry.spell, command: intent.command }),
      onSent: () => this.askedAt.set(key, this.deps.now())
    });
    if (offered !== 'unavailable') return;
    this.noList = true;
    this.say(key, 'no-list', t('automation.blessing.rollNoList', { spell: entry.spell }));
  }

  private say(key: string, what: string, message: string): void {
    if (this.said.get(key) === what) return;
    this.said.set(key, what);
    this.deps.notice?.(message, 'bless');
  }
}
