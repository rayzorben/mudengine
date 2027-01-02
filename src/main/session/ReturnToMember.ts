/**
 * Leading, a member the lap waits for (`PartyRejoin.away`: a hangup, or left
 * behind) is waited for in the room they were last seen in (the user,
 * 2026-11-04: Rayzor stepped out of Brakkle's room and waited next door, so
 * Brakkle could not be invited). While the party waits on nobody else and
 * nothing moves or fights, one walk there through `ComeBack.askedTo`, which
 * plans it within `party.comebackRooms` steps (any number for a member this
 * character's teleport left, or one away `party.fetchMinutes` who answered
 * `@where`), invites them on arrival and leaves the resume to the wait. Not
 * into a room that hurts. Once a room per member until stood in, and once more
 * for each later answer.
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { standingHere, type CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { roomAddress, type RoomId } from '../../shared/world';
import { COMEBACK } from './ComeBack';

export interface ReturnToMemberPort {
  /** Where `who` was last seen in `Also here:` (`PlayerRecord.lastRoom`). */
  lastSeen(who: string): RoomId | null;
  /**
   * Whether `who` is still being asked where they stand (`MemberWhere.unsettled`):
   * the room they were last seen in may be a step old, so the walk waits for
   * the answer or its lapse (Rayzor walked away from Yang, 2026-12-02).
   */
  asking(who: string): boolean;
  /** When the `@where` that fetches `who` from any distance was asked, once answered (`MemberWhere.located`). */
  located(who: string): number | null;
  /**
   * Whether the party's wait holds the lap or route for members away alone
   * (`PartyWait.holdingOnlyForAway`): a member held or resting here is dropped
   * by the realm when the leader steps off.
   */
  holding(): boolean;
  /** A fight here, the state's or one only its signs show (`fightHere`). */
  fighting(state: CharacterState): boolean;
  /**
   * Whether anything moves the character now: a walk, a walk back, a step out
   * of a room that hurts. A move still out is `ComeBack`'s to wait for.
   */
  moving(): boolean;
  /** `RoomHazards.roomHurts`, as a yes or no. */
  hurts(room: RoomId): boolean;
  /**
   * Whether this character is still under its own rest limits (`stillFor`, as
   * one already resting): a teleport's landing is rested in before the walk
   * back (the user, 2026-11-26: after a teleport, on once health and mana are
   * back to the rest limits).
   */
  recovering(state: CharacterState): boolean;
  /** `party.comebackRooms`: 0 never walks back. */
  rooms(): number;
  /** The one leg there within `limit` steps, invited on arrival, refusals said (`ComeBack.askedTo`). */
  walkTo(who: string, to: RoomId, limit: number): void;
  notice: NoticeSink;
}

export class ReturnToMember {
  /**
   * The room each member, lower-cased, was walked back to or refused for, until
   * this character stands in it, and the `located` it was walked on, if any.
   */
  private readonly done = new Map<string, { room: RoomId; located: number | null }>();
  /** Each member, lower-cased, whose walk is said to wait for their `@where` answer. */
  private readonly waiting = new Set<string>();
  /** Each member, lower-cased, this character's own teleport left, while the lap waits for them. */
  private readonly far = new Set<string>();
  /** Each of those whose walk is said to wait for this character's own rest. */
  private readonly resting = new Set<string>();

  constructor(private readonly port: ReturnToMemberPort) {}

  /** Every state, with the members the lap waits for. */
  onCharacter(state: CharacterState, away: readonly string[]): void {
    const here = roomAddress(state.room);
    const owed = new Set(away.map((who) => who.toLowerCase()));
    for (const [key, { room }] of [...this.done]) {
      if (!owed.has(key) || room === here) this.done.delete(key);
    }
    for (const key of [...this.waiting]) if (!owed.has(key)) this.waiting.delete(key);
    for (const key of [...this.far]) if (!owed.has(key)) this.far.delete(key);
    for (const key of [...this.resting]) if (!owed.has(key)) this.resting.delete(key);
    // Before the realm the room is the one remembered from the last session: no walk is spent on it.
    if (state.phase !== 'in-game') return;
    if (here === null || state.party.following !== null || this.port.fighting(state)) return;
    const rooms = this.port.rooms();
    if (rooms <= 0 || !this.port.holding() || this.port.moving()) return;
    const standing = standingHere(state);
    for (const who of away) {
      const key = who.toLowerCase();
      const to = this.port.lastSeen(who);
      if (to === null || to === here || standing.has(key)) continue;
      const located = this.port.located(who);
      const done = this.done.get(key);
      if (done?.room === to && (located === null || done.located === located)) continue;
      const anyDistance = this.far.has(key) || located !== null;
      // Out of a teleport the walk is back into what was left, so the rest comes first; said once.
      if (anyDistance && this.port.recovering(state)) {
        if (!this.resting.has(key))
          this.port.notice(t('session.comeBack.returnRestsFirst', { who, address: to }), COMEBACK);
        this.resting.add(key);
        continue;
      }
      if (this.port.asking(who)) {
        if (!this.waiting.has(key))
          this.port.notice(
            t('session.comeBack.returnWaitsForWhere', { who, address: to }),
            COMEBACK
          );
        this.waiting.add(key);
        continue;
      }
      this.waiting.delete(key);
      this.done.set(key, { room: to, located });
      if (this.port.hurts(to)) {
        this.port.notice(t('session.comeBack.returnHurts', { who, address: to }), COMEBACK);
        continue;
      }
      this.port.walkTo(who, to, anyDistance ? Number.POSITIVE_INFINITY : rooms);
      // One walk at a time: the next member waits for this one to land.
      return;
    }
  }

  /**
   * This character's own teleport left `members` where they stood: each is
   * walked back for however far it is, since a town teleport lands further
   * off than any `comebackRooms`. Rayzor walked back from Silvermere alone
   * into a barrow wight, with Yang still in the corridor (MajorBBS, 2026-12-11).
   */
  teleportedFrom(members: readonly string[]): void {
    for (const who of members) this.far.add(who.toLowerCase());
  }

  forget(): void {
    this.done.clear();
    this.waiting.clear();
    this.far.clear();
    this.resting.clear();
  }
}
