/**
 * A party member cured under `healParty`, beside `Cures`, which cures this
 * character: poison where the party list prints `P` in the member's row
 * (todo 80; captures 039, 136) or the member's shared sheet says so, and any
 * condition the sheet says. A joined member standing here who said MegaMUD's
 * `@held`, `@blind` or `@diseased`, or `@wait (poisoned)` or `(blinded)`, is
 * cast one cure on that word (issue 22), within `tuning.spells.partyHeldMs`
 * and short of their `@ok`. A sharer outside the party is cured the same way
 * while the room shows them here (`PeerCare`, todo 20261031-1156-01).
 * `<word> <member>` with the cure box's spell where it reaches another
 * character, else the book's cheapest that does; a cure that changes nothing
 * waits 15 s, doubling to 120 s, per member and cure. `mudengine-automation` ›
 * `parts/recovery.md`.
 */
import type { CommandQueue } from './CommandQueue';
import { canPayFor, manaAtLeast } from './mana';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { joinedMembers, standingHere, type CharacterState } from '../../shared/character';
import { CURES, type Cure, type SpellsConfig } from '../../shared/config';
import type { SharedSheet } from '../../shared/peers';
import { readWaitReason, type MemberWord } from '../../shared/remotes';
import {
  castsBare,
  castsOnOthers,
  cheapestCure,
  CURE_CONDITION,
  gatedCast,
  OPEN_CAST_GATE,
  resolveSpell,
  spellCost,
  spellTargeting,
  stamped,
  type CastGate
} from '../../shared/spellcraft';
import type { WorldSpell } from '../../shared/world';
import type { SessionModule } from './Module';
import type { NoticeSink } from '../../shared/decisionSettings';
import { curesFor, peerCareNeeds, type CureNeed } from './PeerCare';

export interface PartyCureParts {
  queue: CommandQueue;
  realmSpell: (name: string) => WorldSpell | null;
  gate?: CastGate;
  notice?: NoticeSink;
  now?: () => number;
  /** The fresh sheets other players share with this character (`Peers.sheetsFor`). */
  sheets?: () => readonly SharedSheet[];
}

/** A cure a member asked for by word; `saidAway` once their being out of the room was said. */
interface AskedCure extends CureNeed {
  at: number;
  saidAway: boolean;
}

export class PartyCures implements SessionModule {
  /**
   * Per cure and member, lower-cased: when the next cast may go, the wait
   * after it, and whether a member's word bought the cast it follows.
   */
  private readonly waits = new Map<string, { at: number; wait: number; word: boolean }>();
  /** Per cure and member (`keyOf`): the cure a member's own word asked for, and when. */
  private readonly asked = new Map<string, AskedCure>();
  /** The cures no spell in reach answers, each said once a session. */
  private readonly saidNone = new Set<Cure>();
  private readonly now: () => number;
  private readonly gate: CastGate;

  constructor(
    private config: SpellsConfig,
    private enabled: boolean,
    private readonly parts: PartyCureParts
  ) {
    this.now = parts.now ?? (() => Date.now());
    this.gate = parts.gate ?? OPEN_CAST_GATE;
  }

  configure(config: SpellsConfig, enabled: boolean): void {
    this.config = config;
    this.enabled = enabled;
  }

  reset(): void {
    this.waits.clear();
    this.asked.clear();
    this.saidNone.clear();
  }

  /**
   * A member's word, from `Remotes`: `@held`, `@blind` and `@diseased` ask for
   * their cure, `@wait (poisoned)` and `(blinded)` for poison's and
   * blindness's, and `@ok` ends them all. Festus's log, 2026-12-01: Cretin's
   * `@wait (poisoned)` came out of a fight, no party list was asked, and no
   * cure went until the player typed one. A word buys one sent cast, as a
   * `@heal` does: nothing says `@ok` after `@blind` or `@diseased`, so a word
   * kept until it lapsed recast on a member already cured (issue 22). The
   * asker says it again while the condition lasts (`AskForAid`).
   */
  memberSaid(who: string, word: MemberWord, argument: string | null): void {
    if (word === 'ok') {
      for (const cure of CURES) this.asked.delete(keyOf({ member: who, cure }));
      return;
    }
    const cure = cureAskedFor(word, argument);
    if (cure === null) {
      // This client's follower states one reason at a time (`FollowerPacing`), so
      // another stated reason ends a poisoning it said. A bare `@wait` ends nothing.
      if (readWaitReason(argument) !== 'unstated') {
        this.asked.delete(keyOf({ member: who, cure: 'poison' }));
      }
      return;
    }
    this.asked.set(keyOf({ member: who, cure }), {
      member: who,
      cure,
      at: this.now(),
      saidAway: false
    });
  }

  onCharacter(state: CharacterState): void {
    if (!this.enabled || !this.config.healParty || state.phase !== 'in-game') return;
    this.expireAsked();
    const needs = this.needs(state);
    // A member no longer marked or held starts over at the shortest wait.
    const due = new Set(needs.map(keyOf));
    // A word is spent on its cast, so a member still asking is no longer due between words;
    // their wait is kept a wait past its end, and a word said again inside that doubles it.
    for (const [key, { at, wait, word }] of [...this.waits]) {
      if (!due.has(key) && !(word && this.now() < at + wait)) this.waits.delete(key);
    }
    if (needs.length === 0 || !manaAtLeast(state, this.config.minMana)) return;
    const at = this.now();
    for (const need of needs) {
      const key = keyOf(need);
      const waited = this.waits.get(key);
      if (waited !== undefined && at < waited.at) continue;
      const spell = this.spellFor(state, need.cure);
      if (spell === null) continue;
      const found = resolveSpell(spell, state.spellbook, this.parts.realmSpell);
      if (!canPayFor(state, spellCost(found))) continue;
      const { partyCureRetryMs: first, partyCureRetryMaxMs: most } = tuning().spells;
      const bare = castsBare(spellTargeting(this.parts.realmSpell(spell)?.targets));
      this.parts.queue.enqueue({
        command: bare ? found.word : `${found.word} ${need.member}`,
        priority: 'combat',
        coalesceKey: `party-cure:${key}`,
        decision: 'cure-party',
        expiresAt: at + tuning().spells.cureExpiresMs,
        reason: reasonFor(need),
        ...gatedCast(this.gate, found.configured, () => {
          const wait = waited === undefined ? first : Math.min(waited.wait * 2, most);
          const word = this.asked.has(key);
          const unstamp = stamped(this.waits, key, { at: this.now() + wait, wait, word });
          const unspend = spent(this.asked, key);
          return () => {
            unstamp();
            unspend();
          };
        })
      });
      return;
    }
  }

  /**
   * Who wants curing of what: a member the party list or its sheet calls
   * poisoned, a member whose sheet says another condition, a joined member
   * standing here who asked by word lately, and a sharer outside the party
   * standing here (`PeerCare`). The party list's `P` is read on every realm:
   * MajorMUD prints it as GreaterMUD's source does (captures 039, 136).
   */
  private needs(state: CharacterState): CureNeed[] {
    const here = standingHere(state);
    // This character's own row is `Cures`'s: the server answers `cure <own name>` with `You don't see`.
    const members = joinedMembers(state).flatMap((member) => {
      const key = member.name.toLowerCase();
      const sheet = curesFor(member.afflictions);
      // The listing's P and a member's own word are said beside the sheet; any one counts.
      const wants = (cure: Cure): boolean =>
        sheet.includes(cure) ||
        (cure === 'poison' && member.activity?.state === 'poisoned') ||
        this.askedHere(member.name, cure, here.has(key));
      return CURES.filter(wants)
        .filter((cure) => cure !== 'freedom' || here.has(key))
        .map((cure): CureNeed => ({ member: member.name, cure }));
    });
    return [...members, ...peerCareNeeds(state, this.parts.sheets?.() ?? [])];
  }

  /**
   * Whether a member's word asks for this cure where the cast can reach them.
   * A word from another room is kept, and said once to be waiting.
   */
  private askedHere(member: string, cure: Cure, here: boolean): boolean {
    const word = this.asked.get(keyOf({ member, cure }));
    if (word === undefined || here) return word !== undefined;
    if (!word.saidAway) {
      word.saidAway = true;
      this.parts.notice?.(t('automation.cure.partyAway', { member, cure }), 'cure-party');
    }
    return false;
  }

  /** A word older than `partyHeldMs` with no `@ok` is let go, and said to be. */
  private expireAsked(): void {
    const at = this.now();
    for (const [key, word] of this.asked) {
      if (at - word.at <= tuning().spells.partyHeldMs) continue;
      this.asked.delete(key);
      const { member, cure } = word;
      this.parts.notice?.(t('automation.cure.partyLapsed', { member, cure }), 'cure-party');
    }
  }

  /** The cure box's spell where it reaches another character, else the book's cheapest that does. */
  private spellFor(state: CharacterState, cure: CureNeed['cure']): string | null {
    const boxed = this.config.cures[cure].trim();
    const reaches = (name: string): boolean => {
      const realm = this.parts.realmSpell(name);
      return realm === null || castsOnOthers(spellTargeting(realm.targets));
    };
    if (boxed.length > 0 && reaches(boxed)) return boxed;
    const book = state.spellbook ?? [];
    const best = cheapestCure(book, this.parts.realmSpell, cure, castsOnOthers);
    if (best === null && !this.saidNone.has(cure)) {
      this.saidNone.add(cure);
      this.parts.notice?.(noneFor(cure), 'cure-party');
    }
    return best;
  }
}

const keyOf = (need: CureNeed): string => `${need.cure}:${need.member.toLowerCase()}`;

/**
 * The cure a member's word asks for (`CURE_CONDITION`, read backwards): a cure
 * word is its condition's name, and a `@wait` names one by its bracket. Only
 * `(poisoned)` and `(blinded)` count there, since `(can't move)` is confusion
 * as well as a hold, and the `@held` after it asks for freedom. Null otherwise.
 */
function cureAskedFor(word: Exclude<MemberWord, 'ok'>, argument: string | null): Cure | null {
  const reason = word === 'wait' ? readWaitReason(argument) : null;
  const condition =
    word !== 'wait' ? word : reason === 'poisoned' || reason === 'blind' ? reason : null;
  return CURES.find((cure) => CURE_CONDITION[cure] === condition) ?? null;
}

/** A member's word spent on the cast that answers it; the undo gives it back to a refunded cast. */
function spent<K, V>(words: Map<K, V>, key: K): () => void {
  const word = words.get(key);
  words.delete(key);
  return () => {
    if (word !== undefined && !words.has(key)) words.set(key, word);
  };
}

/** Why a cure is cast. */
function reasonFor(need: CureNeed): string {
  switch (need.cure) {
    case 'poison':
      return t('automation.cure.partyReason', { member: need.member });
    case 'blindness':
      return t('automation.cure.partyBlindReason', { member: need.member });
    case 'disease':
      return t('automation.cure.partyDiseaseReason', { member: need.member });
    case 'freedom':
      return t('automation.cure.partyFreeReason', { member: need.member });
    default: {
      const never: never = need.cure;
      return never;
    }
  }
}

/** What is said once where no spell in reach casts a cure. */
function noneFor(cure: CureNeed['cure']): string {
  switch (cure) {
    case 'poison':
      return t('automation.cure.partyNone');
    case 'blindness':
      return t('automation.cure.partyBlindNone');
    case 'disease':
      return t('automation.cure.partyDiseaseNone');
    case 'freedom':
      return t('automation.cure.partyFreeNone');
    default: {
      const never: never = cure;
      return never;
    }
  }
}
