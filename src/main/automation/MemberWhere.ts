/**
 * Leading, a member the party is owed back (`PartyRejoin.away`) who is in the
 * realm and not in the room is asked `@where` (the user, 2026-12-02: the
 * client restarted with Rayzor's `n` unanswered, both came back one room on,
 * and Rayzor walked back to the room Yang was last seen in, away from Yang).
 * Asked when they are first seen in the realm, when a command naming them is
 * answered `You don't see <name> here!`, and on reaching the room they were
 * last seen in without finding them, and every `party.fetchMinutes` they stay
 * away; never twice within `tuning.remotes.whereAgainMs`. The answer's room is where `ReturnToMember`
 * walks, and until it comes that walk waits (`unsettled`). A member who says
 * they stand in this room is looked for by printing the room again, and so is
 * each member, once per connection, with their first `@where`.
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import { standingHere, type CharacterState } from '../../shared/character';
import { REREAD_ROOM } from '../../shared/commands';
import type { AutomationConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { roomAddress, type RoomId } from '../../shared/world';
import type { CommandQueue } from './CommandQueue';
import { REJOIN, type PartyRejoin } from './PartyRejoin';
import type { WhereAsks } from './WhereAsks';

export interface MemberWhereEvents {
  notice?: NoticeSink;
  /** Telepath `@where` to `who`; whether the queue took it. */
  ask(who: string): boolean;
  /** Whether `who` has been seen in the realm on this connection (`PlayerRecord.online`). */
  online(who: string): boolean;
  /** Where `who` was last seen, or said they were (`PlayerRecord.lastRoom`). */
  lastSeen(who: string): RoomId | null;
}

/** The last `@where` to a member: when it went, and the room this character stood in. */
interface Asked {
  at: number;
  from: RoomId | null;
  /** Whether it was answered with a room. */
  answered: boolean;
}

export class MemberWhere {
  /** Each member asked on this connection, lower-cased. */
  private readonly asked = new Map<string, Asked>();
  /** Members a command was refused for as not here since they were last asked, lower-cased. */
  private readonly missed = new Set<string>();
  /** Members the room was printed again for on this connection, lower-cased. */
  private readonly looked = new Set<string>();
  /** When the realm was entered on this connection, until which nobody's being in it is known. */
  private enteredAt: number | null = null;

  constructor(
    private config: AutomationConfig,
    private readonly queue: Pick<CommandQueue, 'enqueue'>,
    private readonly rejoin: Pick<PartyRejoin, 'away' | 'awaySince'>,
    private readonly asks: Pick<WhereAsks, 'outstanding'>,
    private readonly events: MemberWhereEvents,
    private readonly now: () => number = Date.now
  ) {}

  configure(config: AutomationConfig): void {
    this.config = config;
  }

  reset(): void {
    this.asked.clear();
    this.missed.clear();
    this.looked.clear();
    this.enteredAt = null;
  }

  /** `You don't see Yang here!`: an invite, or anything else, found the member gone. */
  onBlock(block: Block): void {
    if (block.type !== 'target-missing') return;
    const target = block.groups['target']?.toLowerCase();
    if (target === undefined) return;
    if (this.rejoin.away.some((who) => who.toLowerCase() === target)) this.missed.add(target);
  }

  onCharacter(state: CharacterState): void {
    if (state.phase !== 'in-game') return;
    const now = this.now();
    this.enteredAt ??= now;
    const away = this.rejoin.away;
    const owed = new Set(away.map((who) => who.toLowerCase()));
    for (const key of [...this.asked.keys()]) if (!owed.has(key)) this.asked.delete(key);
    for (const key of [...this.missed]) if (!owed.has(key)) this.missed.delete(key);
    if (!this.asking() || state.party.following !== null) return;
    const here = roomAddress(state.room);
    const standing = standingHere(state);
    for (const who of away) {
      const key = who.toLowerCase();
      if (standing.has(key)) {
        // Found: gone again later, they are asked again.
        this.asked.delete(key);
        this.missed.delete(key);
        continue;
      }
      if (!this.events.online(who)) continue;
      const last = this.asked.get(key);
      const arrived = here !== null && here === this.events.lastSeen(who) && last?.from !== here;
      const due = this.fetchDue(who, last, now);
      if (last !== undefined && !this.missed.has(key) && !arrived && !due) continue;
      if (last !== undefined && now - last.at < tuning().remotes.whereAgainMs) continue;
      if (!this.events.ask(who)) continue;
      this.asked.set(key, { at: now, from: here, answered: false });
      this.missed.delete(key);
      this.events.notice?.(t('automation.party.askWhere', { member: who }), REJOIN);
      this.lookOnce(who);
    }
  }

  /** When `who` has been away long enough to be fetched from any distance; null where nobody is. */
  private fetchedFrom(who: string): number | null {
    const { fetchMinutes, comebackRooms } = this.config.party;
    const since = this.rejoin.awaySince(who);
    if (since === null || fetchMinutes <= 0 || comebackRooms <= 0) return null;
    return since + fetchMinutes * 60_000;
  }

  /** Whether `who` is asked again for the walk that fetches them, each `party.fetchMinutes`. */
  private fetchDue(who: string, last: Asked | undefined, now: number): boolean {
    const from = this.fetchedFrom(who);
    if (last === undefined || from === null || now < from) return false;
    return last.at < from || now - last.at >= this.config.party.fetchMinutes * 60_000;
  }

  /**
   * When `who`, away `party.fetchMinutes` or longer, was asked the `@where`
   * they have answered since: each such answer is fetched from any distance,
   * once (`ReturnToMember`). Null until then.
   */
  located(who: string): number | null {
    const last = this.asked.get(who.toLowerCase());
    const from = this.fetchedFrom(who);
    if (last === undefined || from === null) return null;
    return last.answered && last.at >= from ? last.at : null;
  }

  /**
   * The room is printed again for a member the first time they are asked on a
   * connection. Stock MajorMUD prints nothing to the room when a player comes
   * back into the realm, and Yang's `@where` answer from a room too dark to
   * read had no exits or address, so Rayzor did not know Yang stood beside
   * him and ran south alone at 32% health (OCI, 2026-12-11 03:19:50).
   */
  private lookOnce(who: string): void {
    const key = who.toLowerCase();
    if (this.looked.has(key)) return;
    const taken = this.look(t('automation.party.reasonLookForEntered', { member: who }));
    if (!taken) return;
    this.looked.add(key);
    this.events.notice?.(t('automation.party.memberEntered', { member: who }), REJOIN);
  }

  /** Print the room again, to list who stands in it; whether the queue took it. */
  private look(reason: string): boolean {
    return this.queue.enqueue({
      command: REREAD_ROOM,
      priority: 'probe',
      coalesceKey: 'party:where:look',
      reason,
      decision: REJOIN
    });
  }

  /**
   * Whether where `who` stands is still being found out, so a walk to the room
   * they were last seen in waits: their `@where` is out, or the realm was
   * entered within `replyMs` and nothing has asked them yet, since who is in
   * it is not known until the first lines after the dial.
   */
  unsettled(who: string): boolean {
    if (!this.asking()) return false;
    const now = this.now();
    if (this.asks.outstanding(who, now)) return true;
    if (this.asked.has(who.toLowerCase()) || this.enteredAt === null) return false;
    return now - this.enteredAt < tuning().remotes.replyMs;
  }

  /**
   * A member answered `@where` with a room, `at`. This room, with `Also here:`
   * not listing them, is printed again: stock MajorMUD prints nothing to the
   * room when a player comes back into the realm (Rayzor's log, 2026-12-02),
   * and `AutoInvite` invites whom the room lists.
   */
  answered(who: string, at: RoomId, state: CharacterState): void {
    const key = who.toLowerCase();
    if (!this.rejoin.away.some((member) => member.toLowerCase() === key)) return;
    const asked = this.asked.get(key);
    if (asked !== undefined) asked.answered = true;
    if (at !== roomAddress(state.room) || standingHere(state).has(key)) return;
    if (!this.config.enabled) {
      this.events.notice?.(t('automation.party.memberSaysHereOff', { member: who }), REJOIN);
      return;
    }
    const taken = this.look(t('automation.party.reasonLookForMember', { member: who }));
    if (taken) this.events.notice?.(t('automation.party.memberSaysHere', { member: who }), REJOIN);
  }

  /** An ask is a send, under the master switch; the answer is read under the remotes' own. */
  private asking(): boolean {
    return this.config.enabled && this.config.remotes.enabled;
  }
}
