/**
 * Leading, a joined member the realm left standing as this character stepped
 * off, and still lists in the party. Stock MajorMUD does that and prints no
 * leave line (Rayzor and Yang, MajorBBS, 2026-12-31 18:48:28 and 19:31:21), so
 * the only sign is an arrival that never prints. A member who came this far
 * and was not seen in a room already left is asked `@where`, and the party
 * list with them: still listed, and in none of the rooms walked since, they
 * are left behind (`PartyRejoin.stranded`). A sneaking follower prints no
 * arrival either (Brakkle, 2026-12-28); one answer from a room walked through
 * settles them until they are next seen. `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import { partyMembers, standingHere, type CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { roomAddress, type RoomId } from '../../shared/world';
import { PartyCompany } from './PartyCompany';
import { REJOIN, type PartyRejoin } from './PartyRejoin';

export interface MemberStrandedEvents {
  notice?: NoticeSink;
  /** Telepath `@where` to `who`; whether the queue took it. */
  ask(who: string): boolean;
  /** Ask for the party list; whether the queue took it or one already waits. */
  listParty(): boolean;
}

/** `@where` is out: what has come back of it and of the party list. */
interface Question {
  kind: 'asked';
  at: number;
  /** The rooms entered since the member was last seen, any of which they may answer from. */
  walked: Set<RoomId>;
  /** Whether a room that could not be placed was among them: their answer may be from it. */
  unplaced: boolean;
  answer: RoomId | null;
  /** Whether the queue took the ask for the party list, and whether one has come since. */
  listAsked: boolean;
  listed: boolean;
}

/**
 * A member not seen in the room stood in: `unseen` until a room is left
 * without them, then `asked`, and `settled` when nothing more is to be asked
 * until they are seen.
 */
type Missing = { kind: 'unseen'; walked: Set<RoomId> } | Question | { kind: 'settled' };

export class MemberStranded {
  private readonly company = new PartyCompany();
  /** Each member not seen in the room stood in, by lower-cased name. */
  private readonly missing = new Map<string, Missing>();
  private here: RoomId | null = null;

  constructor(
    private config: AutomationConfig,
    private readonly rejoin: Pick<PartyRejoin, 'away' | 'stranded'>,
    private readonly events: MemberStrandedEvents,
    private readonly now: () => number = Date.now
  ) {}

  configure(config: AutomationConfig): void {
    this.config = config;
  }

  reset(): void {
    this.company.forget();
    this.missing.clear();
    this.here = null;
  }

  onBlock(block: Block): void {
    if (block.type !== 'party-roster') return;
    for (const missing of this.missing.values())
      if (missing.kind === 'asked') missing.listed = true;
  }

  onCharacter(state: CharacterState): void {
    const { enabled, remotes } = this.config;
    // Both questions are sends, and the answer is read under the remotes' switch.
    if (!enabled || !remotes.enabled || state.phase !== 'in-game' || state.party.following !== null)
      return this.reset();
    const led = this.company.seenWith(partyMembers(state), state);
    const members = new Set(led.map((who) => who.toLowerCase()));
    for (const key of [...this.missing.keys()]) if (!members.has(key)) this.missing.delete(key);
    const standing = standingHere(state);
    for (const key of standing) this.missing.delete(key);
    const here = roomAddress(state.room);
    if (here === null) {
      this.passUnplaced();
      return;
    }
    const moved = this.here !== null && this.here !== here;
    this.here = here;
    const away = new Set(this.rejoin.away.map((who) => who.toLowerCase()));
    for (const who of led) {
      const key = who.toLowerCase();
      if (standing.has(key)) continue;
      // Already owed: let go by the player, they are not asked again until seen.
      if (away.has(key)) this.missing.set(key, { kind: 'settled' });
      else this.unseen(who, key, here, moved);
    }
  }

  /** A member answered `@where` with the room `at`. */
  answered(who: string, at: RoomId): void {
    const missing = this.missing.get(who.toLowerCase());
    if (missing?.kind === 'asked') missing.answer = at;
  }

  /** A room with no address: a follower may answer from it, so the rooms walked are not all known. */
  private passUnplaced(): void {
    for (const [key, missing] of this.missing) {
      if (missing.kind === 'unseen') this.missing.delete(key);
      else if (missing.kind === 'asked') missing.unplaced = true;
    }
  }

  private unseen(who: string, key: string, here: RoomId, moved: boolean): void {
    const missing = this.missing.get(key);
    if (missing === undefined) {
      // The follower's arrival prints after the leader's room, so the room entered is not proof yet.
      if (moved) this.missing.set(key, { kind: 'unseen', walked: new Set([here]) });
      return;
    }
    switch (missing.kind) {
      case 'unseen':
        missing.walked.add(here);
        if (missing.walked.size > 1) this.ask(who, key, missing.walked);
        return;
      case 'asked':
        missing.walked.add(here);
        this.weigh(who, key, missing);
        return;
      case 'settled':
        return;
      default: {
        const never: never = missing;
        return never;
      }
    }
  }

  /** A room of `walked` was left with the member never seen in it. */
  private ask(who: string, key: string, walked: Set<RoomId>): void {
    if (!this.events.ask(who)) return;
    this.say(t('automation.party.askNotSeen', { member: who }));
    this.missing.set(key, {
      kind: 'asked',
      at: this.now(),
      walked,
      unplaced: false,
      answer: null,
      listAsked: this.events.listParty(),
      listed: false
    });
  }

  /** What the answers so far come to; every end but the member being seen is said. */
  private weigh(who: string, key: string, question: Question): void {
    const { answer, listed, walked, at } = question;
    if (!listed) question.listAsked ||= this.events.listParty();
    if (answer !== null && walked.has(answer)) {
      this.missing.set(key, { kind: 'settled' });
      this.say(t('automation.party.notSeenWith', { member: who, address: answer }));
      return;
    }
    if (answer !== null && question.unplaced) {
      // Asked afresh on the next steps, unless they are seen first.
      this.missing.delete(key);
      this.say(t('automation.party.notSeenUnplaced', { member: who, address: answer }));
      return;
    }
    if (answer !== null && listed) {
      this.missing.set(key, { kind: 'settled' });
      this.rejoin.stranded(who, answer);
      return;
    }
    const { replyMs } = tuning().remotes;
    if (this.now() - at <= replyMs) return;
    const seconds = Math.round(replyMs / 1000);
    if (answer === null) {
      this.missing.set(key, { kind: 'settled' });
      this.say(t('automation.party.notSeenUnanswered', { member: who, seconds }));
      return;
    }
    this.missing.delete(key);
    this.say(t('automation.party.notSeenUnlisted', { member: who, address: answer, seconds }));
  }

  private say(message: string): void {
    this.events.notice?.(message, REJOIN);
  }
}
