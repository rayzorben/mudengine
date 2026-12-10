/**
 * A party member cured under `healParty`, beside `Cures`, which cures this
 * character: poison where GreaterMUD's listing prints `P` in the member's row
 * (todo 80) or the member's shared sheet says so, disease where the sheet
 * does, a hold where the sheet says held. A joined member standing here who
 * said `@held` or `@wait (poisoned)` is cured on that word, until their `@ok`
 * or `tuning.spells.partyHeldMs`. A sharer outside the party is cured the same
 * way while the room shows them here (`PeerCare`, todo 20261031-1156-01).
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
import type { SpellsConfig } from '../../shared/config';
import type { SharedSheet } from '../../shared/peers';
import type { RealmFamily } from '../../shared/realm';
import { readWaitReason, type PacingWord } from '../../shared/remotes';
import {
  castsBare,
  castsOnOthers,
  cheapestCure,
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
import { curesFor, OTHER_CURES, peerCareNeeds, type CureNeed, type OtherCure } from './PeerCare';

export interface PartyCureParts {
  queue: CommandQueue;
  realmSpell: (name: string) => WorldSpell | null;
  /** The family the server's own lines told; null until they have. */
  family: () => RealmFamily | null;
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
  /** Per cure and member, lower-cased: when the next cast may go and the wait after it. */
  private readonly waits = new Map<string, { at: number; wait: number }>();
  /** Per cure and member (`keyOf`): the cure a member's own word asked for, and when. */
  private readonly asked = new Map<string, AskedCure>();
  /** The cures no spell in reach answers, each said once a session. */
  private readonly saidNone = new Set<OtherCure>();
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
   * A member's pacing word, from `Remotes`: `@held` asks for the hold's cure,
   * `@wait (poisoned)` for poison's, and `@ok` ends both. Festus's log,
   * 2026-12-01: Cretin's `@wait (poisoned)` came out of a fight, no party
   * listing was asked, and no cure went until the player typed one.
   */
  memberSaid(who: string, word: PacingWord, argument: string | null): void {
    if (word === 'ok') {
      for (const cure of OTHER_CURES) this.asked.delete(keyOf({ member: who, cure }));
      return;
    }
    const cure: OtherCure = word === 'held' ? 'freedom' : 'poison';
    const reason = word === 'wait' ? readWaitReason(argument) : null;
    if (reason !== null && reason !== 'poisoned') {
      // This client's follower states one reason at a time (`FollowerPacing`), so
      // another stated reason ends a poisoning it said. A bare `@wait` ends nothing.
      if (reason !== 'unstated') this.asked.delete(keyOf({ member: who, cure }));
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
    for (const key of [...this.waits.keys()]) if (!due.has(key)) this.waits.delete(key);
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
          return stamped(this.waits, key, { at: this.now() + wait, wait });
        })
      });
      return;
    }
  }

  /**
   * Who wants curing of what: a member poisoned or diseased, a joined member
   * standing here who asked by word lately or whose sheet says held, and a
   * sharer outside the party standing here (`PeerCare`).
   */
  private needs(state: CharacterState): CureNeed[] {
    const letter = this.parts.family() === 'greatermud';
    const here = standingHere(state);
    // This character's own row is `Cures`'s: the server answers `cure <own name>` with `You don't see`.
    const members = joinedMembers(state).flatMap((member) => {
      const key = member.name.toLowerCase();
      const sheet = curesFor(member.afflictions);
      // The listing's P and a member's own word are said beside the sheet; any one counts.
      const wants = (cure: OtherCure): boolean =>
        sheet.includes(cure) ||
        (cure === 'poison' && letter && member.activity?.state === 'poisoned') ||
        this.askedHere(member.name, cure, here.has(key));
      return OTHER_CURES.filter(wants)
        .filter((cure) => cure !== 'freedom' || here.has(key))
        .map((cure): CureNeed => ({ member: member.name, cure }));
    });
    return [...members, ...peerCareNeeds(state, this.parts.sheets?.() ?? [])];
  }

  /**
   * Whether a member's word asks for this cure where the cast can reach them.
   * A word from another room is kept, and said once to be waiting.
   */
  private askedHere(member: string, cure: OtherCure, here: boolean): boolean {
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

/** Why a cure is cast. */
function reasonFor(need: CureNeed): string {
  switch (need.cure) {
    case 'poison':
      return t('automation.cure.partyReason', { member: need.member });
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
