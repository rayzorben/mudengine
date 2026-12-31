/**
 * Attacking last in a party (`automation.party.attackLast`, MegaMUD's *Attack
 * Last If In Party*). A member's `<Name> moves to attack <monster>.`, or their
 * `<Name> moves to cast <spell> upon <monster>.`, is the server's word that
 * they have just engaged; an attack sent after it makes that monster turn on
 * this character (`AttackCommand.cs:396`, no roll) and each other monster here
 * with 60% (`:501`). Every attack a member makes is answered, at their
 * monster, whatever this character was fighting (the user, 2026-10-25), so a
 * buff, an attack, a heal and an attack are all followed. This unit says when and at what; `AutoCombat` sends it.
 *
 * Two characters attacking last answer each other for ever. A member answered
 * `tuning.combat.attackLastTries` times at one monster with no round between,
 * who attacks it again, attacks last too: their attacks are no longer answered
 * until they leave the party, the setting changes or the character reconnects
 * (OCI, 2026-12-28: kept per monster, Yin sent 17,211 attacks for 5,112
 * kills). Nothing here holds an attack back, so each still opens by its own
 * rules. `mudengine-automation` › parts/combat.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import { joinedMember, type CharacterState } from '../../shared/character';
import type { PartyConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { mobListed } from '../../shared/mobRules';
import { partyFight } from '../../shared/partyEngaged';
import { castAnnounced } from '../../shared/spellcraft';
import { mobKey } from '../../shared/world';

export interface AttackLastEvents {
  notice?: NoticeSink;
}

/** A re-attack owed: at what, and the member whose attack it answers. */
export interface Reattack {
  target: string;
  member: string;
}

interface MemberBlow {
  attacker: string;
  aimed: string;
}

/**
 * Who attacked what, from a line that turns the monster: `<Name> moves to
 * attack <monster>.`, or MajorMUD's announced cast `<Name> moves to cast
 * <spell> upon <monster>.`. The cast turns it as the swing does (MajorBBS
 * wire, Soul's log 2026-12-17 01:45:00 and :05: the troglodyte clawed
 * whichever of Rayzor and Yang cast last). A cast upon a person finds no
 * monster and is answered by nothing.
 */
function memberBlow(block: Block): MemberBlow | null {
  const announcedCast = castAnnounced(block);
  if (block.type !== 'player-attacks' && !announcedCast) return null;
  const attacker = block.groups[announcedCast ? 'caster' : 'attacker'];
  const aimed = block.groups['target'];
  return attacker === undefined || aimed === undefined ? null : { attacker, aimed };
}

/** One member at one monster: what a count of answers is kept by. */
function answerKey(member: string, target: string): string {
  return `${member.toLowerCase()}\n${mobKey(target)}`;
}

export class AttackLast {
  /** This character's re-attacks since the last round's blow, per member and monster. */
  private readonly tries = new Map<string, number>();
  /** The members found to attack last too, by lower-cased name, as the party lists them. */
  private readonly alsoLast = new Map<string, string>();

  constructor(
    private party: PartyConfig,
    private readonly events: AttackLastEvents = {}
  ) {}

  /** The switch turned either way forgets who attacks last too: off and on asks again. */
  configure(party: PartyConfig): void {
    if (party.attackLast !== this.party.attackLast) this.reset();
    this.party = party;
  }

  reset(): void {
    this.tries.clear();
    this.alsoLast.clear();
  }

  /** The re-attack that answers `owed` went out. */
  sent(owed: Reattack): void {
    const key = answerKey(owed.member, owed.target);
    this.tries.set(key, (this.tries.get(key) ?? 0) + 1);
  }

  /**
   * One line, before the tracker applies it: `state` is the line before, so
   * `party.engaged` still says what the member was fighting. A member's
   * attack to answer, or null.
   */
  heard(block: Block, state: CharacterState | null): Reattack | null {
    const blow = memberBlow(block);
    return blow !== null && state !== null ? this.member(state, blow, block.at) : null;
  }

  /** A round's blow (`AutoCombat`'s round list): a re-attack after it is no answer to the last. */
  roundFought(): void {
    this.tries.clear();
  }

  /** Each state: a member who attacks last too and has left the party is answered again. */
  observe(state: CharacterState): void {
    for (const [key, name] of this.alsoLast) {
      if (joinedMember(state, name) !== undefined) continue;
      this.alsoLast.delete(key);
      this.events.notice?.(t('automation.party.attackLastLeft', { member: name }), 'attack-last');
    }
  }

  private member(state: CharacterState, blow: MemberBlow, at: number): Reattack | null {
    if (!this.party.attackLast) return null;
    const { attacker, aimed } = blow;
    if (/^you$/i.test(aimed)) return null;
    const member = joinedMember(state, attacker);
    if (member === undefined || this.alsoLast.has(member.name.toLowerCase())) return null;
    const filed = partyFight(state, aimed, at);
    if (filed === null) return null;
    // A member's area attack pulls every monster; this character answers on its own.
    const target =
      filed.kind === 'room'
        ? state.combat.target
        : (mobListed(state.room.occupants, filed.target)?.name ?? null);
    if (target === null) return null;
    if ((this.tries.get(answerKey(member.name, target)) ?? 0) >= tuning().combat.attackLastTries) {
      return this.attacksLastToo(member.name);
    }
    return { target, member: member.name };
  }

  /** `member` answered every answer: said once, and their attacks are left from here on. */
  private attacksLastToo(member: string): null {
    this.alsoLast.set(member.toLowerCase(), member);
    this.events.notice?.(t('automation.party.attackLastToo', { member }), 'attack-last');
    return null;
  }
}
