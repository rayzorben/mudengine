/**
 * Leading a party through a way that takes it apart, and getting it back
 * together on the far side (todos 839, 67). A `'portal'` step (`go vortex`)
 * moves only whoever typed it, so the leader says `@party <command>` first;
 * a compass exit whose cast lands in one room moves the followers too, then
 * the spell takes each out of the party (`partyCrossing`). On landing it sends
 * `par`, invites back a member standing here who is out of the party, and
 * holds the walk (`Holds.holdForParty`) until everyone is here and in it, or
 * `party.regroupMinutes` runs out (0: no limit), the player walks on (todo
 * 849), or every member waited for sent `@forget` or was uninvited. After
 * `party.fetchMinutes` whoever is missing is handed over to be fetched
 * (`goBack`). A landing under a timed spell is waited in only as long as
 * `standMs` allows. See `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { partyMembers, standingHere, type CharacterState } from '../../shared/character';
import type { Block } from '../../shared/blocks';
import { REREAD_ROOM } from '../../shared/commands';
import type { AutomationConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { partyLine } from '../../shared/remotes';
import {
  roomAddress,
  scatters,
  type Direction,
  type Landing,
  type RoomId
} from '../../shared/world';
import { taken, type CommandQueue, type Intent } from './CommandQueue';
import { PartyCompany } from './PartyCompany';
import { partyListingIntent } from './PartyListing';

const REGROUP: DecisionKind = 'party-regroup';
/** One reprint of the landing at a time, however many reasons meet in the queue. */
const LOOK_KEY = 'party:regroup:look';

export interface PartyRegroupEvents {
  notice?: NoticeSink;
  /**
   * How long the walk may stand in this room under the timed spell the way in
   * cast (`holding breath`), in milliseconds; null where no such spell runs.
   */
  standMs?(state: CharacterState): number | null;
  /**
   * `members` are still missing `party.fetchMinutes` after the landing at
   * `since`: owed back from then, so they are asked where they are and walked
   * back for (`MemberWhere`, `ReturnToMember`).
   */
  goBack?(members: readonly string[], state: CharacterState, since: number): void;
  /**
   * Whether `who` is away and being walked back for, though the realm may
   * still list them: not waited for around a portal on the way to them.
   */
  away?(who: string): boolean;
}

/** `invite <name>`, one per name however it was asked for: an `@invite` and a regroup are one invitation. */
export function inviteIntent(who: string, reason: string, decision: DecisionKind): Intent {
  return {
    command: `invite ${who}`,
    priority: 'user',
    coalesceKey: `remote:invite:${who.toLowerCase()}`,
    reason,
    decision
  };
}

/** `uninvite <who>`: the realm's word for dropping one member, or an invitation, from a party this character leads. */
export function uninviteIntent(who: string, reason: string, decision: DecisionKind): Intent {
  return {
    command: `uninvite ${who}`,
    priority: 'user',
    coalesceKey: `remote:forget:${who.toLowerCase()}`,
    reason,
    decision
  };
}

/**
 * How a step takes the party over, on GreaterMUD. `alone`: a room script's
 * `teleport` or an item's landing moves only whoever typed it and drops them
 * from the party (`TextBlockPart.cs`, `teleport`), so the members must be told.
 * `together`: the followers come through the exit with the leader, then the
 * exit's spell lands each in the same room and out of the party (`Spell.cs`,
 * `TeleportRoom`; `CastExit` casts after the move). `apart`: a draw, which
 * lands each member in a room of their own, so there is no room to wait in and
 * the leader only says the party is apart.
 */
export type PartyCrossing = 'alone' | 'together' | 'apart';

export function partyCrossing(
  direction: Direction | 'portal',
  landing: Landing | undefined
): PartyCrossing | null {
  if (direction === 'portal') return 'alone';
  if (landing === undefined) return null;
  return scatters(landing) ? 'apart' : 'together';
}

/** A step regrouped behind: from, to, who was in the party, and whether its say went (`together` owes none). */
interface Crossing {
  from: RoomId | null;
  to: RoomId;
  members: string[];
  said: boolean;
  /**
   * `together` only: the exit's first answer is the room its table names, which
   * the cast moves the character out of at once (`Expectations.hintCast`), so
   * the regroup passes through one room on the way to `to`.
   */
  passing: boolean;
  /** That room, once seen: every state read in it is still on the way. */
  through: RoomId | null;
}

/** Waiting on the far side for `members`, each by name as the party listing printed it. */
interface Gathering {
  /** The room landed in: the wait is for this room, and walking out of it ends it. */
  at: RoomId;
  members: string[];
  /** Lower-cased names invited back this time, so each is invited once. */
  invited: Set<string>;
  /** Whether a party listing has arrived since landing: before it, the roster is the old room's. */
  listed: boolean;
  /** Whether the queue took the landing's `par` or one already asked for joined it; otherwise it is offered on each state until a listing comes. */
  asked: boolean;
  /** When the landing was read: a listing asked before it is about the old room. */
  landedAt: number;
  /** Lower-cased names whose unread line has had the room reprinted, so each asks once. */
  looked: Set<string>;
  /**
   * `waiting` until `party.fetchMinutes` have passed, `reading` while the room
   * is printed once more, then `due`: whoever is still missing is gone back for.
   */
  fetch: 'waiting' | 'reading' | 'due';
}

export class PartyRegroup {
  private crossing: Crossing | null = null;
  private gathering: Gathering | null = null;
  /** Whether the walk is held for the party, from the portal step. */
  private held = false;
  /** The wait's bound, armed with `held` when `regroupMinutes` sets one. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Armed on landing: when whoever is missing is gone back for. */
  private fetchTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly company = new PartyCompany();
  /** The draw last said to split the party, so a step sent again after a fight says it once; cleared on leaving `from`. */
  private apartAt: { from: RoomId | null; to: RoomId } | null = null;

  constructor(
    private config: AutomationConfig,
    private readonly queue: CommandQueue,
    private readonly events: PartyRegroupEvents = {}
  ) {}

  configure(config: AutomationConfig): void {
    this.config = config;
  }

  /**
   * Whether the walk stands still for the party: from the portal step, not the
   * landing, because `SessionManager` hands a state to the walker before
   * `Remotes`, so the landing's next step is decided before `land` runs. Never
   * in the room being left, where a fight may have recalled the step itself.
   */
  regrouping(state: CharacterState): boolean {
    if (!this.held) return false;
    return this.crossing === null || roomAddress(state.room) !== this.crossing.from;
  }

  /**
   * `regrouping` where the walk takes no other hold for the party: under a
   * timed spell with time to stand (Brakkle, OCI, 2026-12-28 01:39 UTC: Rayzor
   * swam on 3 s after `dive pool` and Brakkle drowned where he landed).
   */
  regroupingUnderSpell(state: CharacterState): boolean {
    // Only where the way in lands, since that is where the wait's time is counted from.
    const landing = this.crossing?.to ?? this.gathering?.at;
    if (roomAddress(state.room) !== landing || !this.regrouping(state)) return false;
    return (this.events.standMs?.(state) ?? 0) > 0;
  }

  /**
   * A step's command is about to be queued. For `alone` the say goes first in
   * the same band, so it reaches the wire ahead of the step and the followers
   * hear it in the room they are about to be left in. It is said to every
   * joined member, and the walk waits for those `PartyCompany` saw with this
   * character since they joined: the room's roster lags a follower's arrival
   * line (Brakkle, 2026-10-31) and never shows a sneaking one (Cretin,
   * 2026-11-27), though the server moves both with the leader.
   */
  stepping(
    command: string,
    direction: Direction | 'portal',
    to: RoomId,
    state: CharacterState,
    landing?: Landing
  ): void {
    const crossing = partyCrossing(direction, landing);
    if (crossing === null) return;
    const { enabled, party } = this.config;
    if (!enabled || state.party.following !== null) return;
    // The say is `relayPortals`'; a `together` crossing owes none and is regrouped behind regardless.
    if (crossing === 'alone' && !party.relayPortals) return;
    const from = roomAddress(state.room);
    const told = partyMembers(state).filter((member) => this.events.away?.(member) !== true);
    if (told.length === 0) return;
    if (crossing === 'apart') {
      this.apart(from, to, told);
      return;
    }
    const members = this.company.seenWith(told, state);
    // The same step sent again after a fight recalled it: the party already heard it.
    const again = this.crossing;
    if (again !== null && again.said && again.from === from && again.to === to) return;
    this.end();
    const together = crossing === 'together';
    const held: Crossing = { from, to, members, said: together, passing: together, through: null };
    this.crossing = held;
    if (crossing === 'alone') {
      this.queue.enqueue({
        command: partyLine(command),
        priority: 'movement',
        reason: t('automation.party.reasonRelay', { command }),
        decision: 'party-relay-portal',
        onSent: () => {
          held.said = true;
        }
      });
    }
    if (members.length === 0) return;
    const minutes = party.regroupMinutes;
    this.held = true;
    this.events.notice?.(
      minutes > 0
        ? t('automation.party.regrouping', { minutes, members: members.join(', ') })
        : t('automation.party.regroupingUntilBack', { members: members.join(', ') }),
      REGROUP
    );
    if (minutes <= 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.end();
      this.events.notice?.(
        t('automation.party.regroupGaveUp', { minutes, members: members.join(', ') }),
        REGROUP
      );
    }, minutes * 60_000);
  }

  /**
   * The player walks on without the party (todo 849): the wait ends as the
   * timeout ends it, said. False when no regroup is pending.
   */
  release(): boolean {
    if (!this.held) return false;
    this.end();
    this.events.notice?.(t('automation.party.regroupReleased'), REGROUP);
    return true;
  }

  /**
   * The walk the wait held was stopped, by a person's Stop or by this
   * character starting to follow somebody, so the next walk is not held for it
   * (Rayzor, 2026-12-01: Stop and a second sale stood behind the wait for
   * Yang). Said only while waiting.
   */
  stopped(reason: string): void {
    if (!this.held) return;
    this.end();
    this.events.notice?.(t('automation.party.regroupStopped', { reason }), REGROUP);
  }

  /**
   * `who` asked to be dropped (`@forget`): not waited for any longer. Their
   * `uninvite`'s answer reaches `onBlock` too, and finds them gone.
   */
  forgo(who: string): void {
    this.drop((member) => member.toLowerCase() === who.toLowerCase());
  }

  /**
   * The player disbanded the party: nobody is waited for or invited back
   * (Yang, OCI, 2026-12-20 05:10:46: Hog was invited back a second after it).
   * Said only while waiting.
   */
  disbanded(): void {
    const held = this.held;
    this.end();
    if (held) this.events.notice?.(t('automation.party.regroupDisbanded'), REGROUP);
  }

  onBlock(block: Block): void {
    /*
     * The leader's own `uninvite` (`has been removed`). `Your party has been
     * disbanded.` is not read: the server prints it when a crossing's drops
     * empty the party (Rayzor, OCI, 2026-10-31), so it says nothing of a wait.
     */
    if (block.type === 'party-left' && block.groups['removed'] !== undefined) {
      const who = block.groups['player'];
      if (who !== undefined) this.forgo(who);
    }
    const gathering = this.gathering;
    if (gathering === null) return;
    if (block.type === 'party-roster' || block.type === 'party-alone') gathering.listed = true;
    // `Obvious exits:` follows `Also here:`, so the room is read.
    if (block.type === 'room-exits' && gathering.fetch === 'reading') gathering.fetch = 'due';
    if (block.type === 'unknown') this.arrivingUnread(gathering, block.text);
  }

  /**
   * A line that starts with a waited-for member's name and reads as nothing
   * is most likely their arrival in a room script's own words (`Brakkle floats
   * up through the hole which the Silver river thunders into.`, 2026-11-06),
   * which names no room: the reprint's `Also here:` says whether they came.
   */
  private arrivingUnread(gathering: Gathering, text: string): void {
    const member = gathering.members.find((name) =>
      text.toLowerCase().startsWith(`${name.toLowerCase()} `)
    );
    if (member === undefined) return;
    const key = member.toLowerCase();
    if (gathering.looked.has(key)) return;
    gathering.looked.add(key);
    this.look(gathering, t('automation.party.reasonLookArrival', { member }));
  }

  /** A bare Enter: the server reprints the room, and who is standing in it with it. */
  private look(gathering: Gathering, reason: string, onSent: () => void = () => {}): void {
    this.queue.enqueue({
      command: REREAD_ROOM,
      priority: 'probe',
      coalesceKey: LOOK_KEY,
      // Only for this wait: once it ends, the walk is moving and the Enter is a stray.
      stillWanted: () => this.gathering === gathering,
      onSent,
      reason,
      decision: REGROUP
    });
  }

  onCharacter(state: CharacterState): void {
    this.company.note(state);
    const here = roomAddress(state.room);
    if (here === null) return;
    if (this.apartAt !== null && here !== this.apartAt.from) this.apartAt = null;
    if (this.crossing !== null) {
      if (here === this.crossing.to) this.land(here, this.crossing.members, state);
      else if (here === this.crossing.from || here === this.crossing.through) return;
      else if (this.crossing.passing) {
        this.crossing.passing = false;
        this.crossing.through = here;
      } else this.leave();
      return;
    }
    if (this.gathering === null) return;
    if (here !== this.gathering.at) this.leave();
    else if (!this.gathering.listed && !this.gathering.asked) this.askForListing(this.gathering);
    else this.gather(this.gathering, state);
  }

  reset(): void {
    this.end();
    this.company.forget();
  }

  dispose(): void {
    this.end();
    this.company.forget();
  }

  /** A draw: each member lands somewhere of their own, so nothing waits; the player is told. */
  private apart(from: RoomId | null, to: RoomId, members: string[]): void {
    if (this.apartAt !== null && this.apartAt.from === from && this.apartAt.to === to) return;
    this.end();
    this.apartAt = { from, to };
    this.events.notice?.(t('automation.party.apart', { members: members.join(', ') }), REGROUP);
  }

  private land(at: RoomId, members: string[], state: CharacterState): void {
    this.crossing = null;
    const standMs = this.events.standMs?.(state) ?? null;
    if (this.held && !this.timeToWait(members, standMs)) return;
    const gathering: Gathering = {
      at,
      members,
      invited: new Set(),
      listed: false,
      asked: false,
      landedAt: Date.now(),
      looked: new Set(),
      fetch: 'waiting'
    };
    this.gathering = gathering;
    // Under a timed spell the wait ends with the spell, and nobody is gone back for.
    if (this.held && standMs === null) this.armFetch(gathering);
    this.askForListing(gathering);
    // The landing's block was printed before anyone followed the character up,
    // so the room is asked for again behind the listing (the user, 2026-11-06).
    this.look(gathering, t('automation.party.reasonLookLanding'));
  }

  /**
   * The room is read once more when the time is up, and who it shows missing
   * is gone back for (`gather`). Yang, a room short of Dhelvanen, was waited
   * for from 08:21 to 15:13 (MajorBBS, 2027-01-02). Not where the wait gives
   * up sooner, or walking back or the invite is switched off or ends by then.
   */
  private armFetch(gathering: Gathering): void {
    const { fetchMinutes, regroupMinutes, comebackRooms, reinviteMinutes } = this.config.party;
    if (fetchMinutes <= 0 || comebackRooms <= 0 || reinviteMinutes <= fetchMinutes) return;
    if (regroupMinutes > 0 && regroupMinutes <= fetchMinutes) return;
    this.fetchTimer = setTimeout(() => {
      this.look(gathering, t('automation.party.reasonLookFetch'), () => {
        gathering.fetch = 'reading';
      });
      // The Enter refused, or lost on the wire: decided on the room as it stands.
      this.fetchTimer = setTimeout(() => {
        this.fetchTimer = null;
        gathering.fetch = 'due';
      }, tuning().remotes.replyMs);
    }, fetchMinutes * 60_000);
  }

  /**
   * Whether the timed spell here leaves time to wait (`ms`, null for none
   * here). The wait then ends with time still to walk out, unless
   * `regroupMinutes` ends it sooner.
   */
  private timeToWait(waited: string[], ms: number | null): boolean {
    if (ms === null) return true;
    const members = waited.join(', ');
    if (ms <= 0) {
      this.end();
      this.events.notice?.(t('automation.party.regroupNoTime', { members }), REGROUP);
      return false;
    }
    const { regroupMinutes } = this.config.party;
    if (regroupMinutes > 0 && regroupMinutes * 60_000 <= ms) return true;
    const seconds = Math.round(ms / 1000);
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.end();
      this.events.notice?.(t('automation.party.regroupSpellOut', { members, seconds }), REGROUP);
    }, ms);
    this.events.notice?.(t('automation.party.regroupUnderSpell', { members, seconds }), REGROUP);
    return true;
  }

  /** `par`, without which the wait cannot see anyone rejoin; with no time limit, a refused one would hold for good. */
  private askForListing(gathering: Gathering): void {
    const intent = partyListingIntent(this.config, REGROUP, gathering.landedAt);
    gathering.asked = taken(this.queue.offer(intent));
  }

  /** Somewhere the portal does not lead: a scatter, or the player walking on by hand. */
  private leave(): void {
    const held = this.held;
    this.end();
    if (held) this.events.notice?.(t('automation.party.regroupLeft'), REGROUP);
  }

  /**
   * The members `gone` picks are out of the party by their word or the
   * leader's (Rayzor, 2026-11-30: Yang sent `@forget` and was uninvited after
   * `sys go sil`, and the walk stood in the Halls of the Dead for him). The
   * last one gone ends the wait and the walk goes on, said either way.
   */
  private drop(gone: (member: string) => boolean): void {
    const waiting = this.gathering ?? this.crossing;
    if (!this.held || waiting === null) return;
    const dropped = waiting.members.filter(gone);
    if (dropped.length === 0) return;
    waiting.members = waiting.members.filter((member) => !gone(member));
    const who = dropped.join(', ');
    if (waiting.members.length > 0) {
      this.events.notice?.(
        t('automation.party.regroupDropped', { who, members: waiting.members.join(', ') }),
        REGROUP
      );
      return;
    }
    this.events.notice?.(t('automation.party.regroupNobodyLeft', { who }), REGROUP);
    this.end();
  }

  private gather(gathering: Gathering, state: CharacterState): void {
    // Going back is decided by who stands here, whatever became of the listing.
    const fetch = gathering.fetch === 'due';
    if (!gathering.listed && !fetch) return;
    const joined = new Set(partyMembers(state).map((name) => name.toLowerCase()));
    const here = standingHere(state);
    const missing = gathering.members.filter((member) => {
      const key = member.toLowerCase();
      return !joined.has(key) || !here.has(key);
    });
    if (missing.length === 0) {
      const held = this.held;
      this.end();
      if (held) this.events.notice?.(t('automation.party.regrouped'), REGROUP);
      return;
    }
    if (fetch && missing.some((member) => !here.has(member.toLowerCase()))) {
      this.end();
      const members = missing.join(', ');
      const minutes = this.config.party.fetchMinutes;
      this.events.notice?.(t('automation.party.regroupGoBack', { members, minutes }), REGROUP);
      // One here and not joined yet with them, or the leader walks back without them.
      this.events.goBack?.(missing, state, gathering.landedAt);
      return;
    }
    for (const member of missing) {
      const key = member.toLowerCase();
      if (joined.has(key) || !here.has(key) || gathering.invited.has(key)) continue;
      gathering.invited.add(key);
      this.events.notice?.(t('automation.party.reinvited', { member }), REGROUP);
      // The `@join` behind it is `InviteFollowUp`'s, off the `[Invited]` row this puts up.
      this.queue.enqueue(
        inviteIntent(member, t('automation.party.reasonReinvite', { member }), REGROUP)
      );
    }
  }

  private end(): void {
    this.apartAt = null;
    this.crossing = null;
    this.gathering = null;
    this.held = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.fetchTimer !== null) clearTimeout(this.fetchTimer);
    this.fetchTimer = null;
  }
}
