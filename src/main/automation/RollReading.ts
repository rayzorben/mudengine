/**
 * Cast Until's reading (`BlessingConfig.until`, `src/shared/castUntil.ts`):
 * whether the bless spell a self row keeps up rolled the figure the row asks
 * for, read off the `abil` list's Spell effects section.
 *
 * A cast is judged only by a list read after it was sent, so `abil` is asked
 * once behind each cast and the row waits for the answer. `Blessings` owns
 * the casting and asks here whether a row's roll is short. A realm with no
 * `abil` never answers, and the row is then cast once like any other.
 * See `mudengine-automation` > `parts/recovery.md`.
 */
import type { CommandQueue } from './CommandQueue';
import { manaAtLeast } from './mana';
import { REFRESH } from './staleness';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { abilityName } from '../../shared/abilities';
import type { BlessingConfig } from '../../shared/blessings';
import { mostRolled, readsAbility, spellEffectSum } from '../../shared/castUntil';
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
function abilityWord(id: number): string {
  return abilityName(id, 'greatermud') ?? `#${id}`;
}

export class RollReading {
  /** When each row's cast last left (`clockKey` → epoch ms): a list older than this says nothing of it. */
  private readonly sentAt = new Map<string, number>();
  /** When `abil` was last sent for each row. */
  private readonly askedAt = new Map<string, number>();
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
    if (list === null || list.at <= Math.max(held.appliedAt, this.lastSent(key))) return 'unread';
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
   * One pass over a row with `until`: asks `abil` where the cast has no list
   * behind it yet, and says each result once. `mayAsk` is false in a fight
   * the row is not cast in.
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
      ability: abilityWord(until.ability),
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
      if (mayAsk) this.ask(entry, key);
      return;
    }
    const at = state.abilities?.at ?? 0;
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

  private ask(entry: BlessingConfig, key: string): void {
    if (this.noList) return;
    const now = this.deps.now();
    if (now - (this.askedAt.get(key) ?? 0) < tuning().spells.blessRetryMs) return;
    const offered = this.queue.offer({
      ...REFRESH.abilities,
      priority: 'probe',
      decision: 'bless',
      expiresAt: now + tuning().spells.buffExpiresMs,
      reason: t('automation.blessing.rollAsk', { spell: entry.spell }),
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
