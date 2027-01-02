/**
 * The last-ditch escape below `retreat` (todo 813): the realm's own teleport,
 * the literal `safety.fleeGoto.command` the realm's `server.yaml` states (a
 * character may state its own; stated nowhere, the family's town teleport,
 * `townTeleportOf`), sent in the emergency band under a fight or a blow in place
 * of another run, and not while a run that landed is still clear
 * (`runLanding`). The fight is broken off on the sent clock until the
 * answer (`Travel.teleportSent`): a new room is the landing, a refusal echoed
 * against it is kept for the connection, a death or leaving the realm drops
 * it, silence gives it up. In a fight it goes behind `break`. `inParty` off
 * keeps a party member put; a leader's `@panic!` sends a follower's at any
 * health (`asked`). Never on the ground. See `mudengine-automation` ›
 * `parts/safety.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CommandQueue } from '../automation/CommandQueue';
import type { SessionModule } from '../automation/Module';
import type { CharacterTracker } from '../parse/CharacterTracker';
import { EchoSince } from '../parse/echo';
import type { Grounded } from './Grounded';
import type { RoomHazards } from './RoomHazards';
import type { Publisher } from './Publisher';
import type { Travel } from './Travel';
import { healthFraction, percentText } from '../../shared/automation';
import type { Block, BlockType } from '../../shared/blocks';
import {
  fightIsRunning,
  partyMembers,
  withAParty,
  type CharacterState,
  type FightSigns,
  type RealmFamily
} from '../../shared/character';
import { breakAhead } from '../automation/breakAhead';
import { partyListingIntent } from '../automation/PartyListing';
import type { AutomationConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { sysGoWayOf, townTeleportOf } from '../../shared/sysGo';
import { landed } from '../../shared/walk';
import { panicCall } from './panicCall';
import { RunLanding } from './runLanding';

/** The action every decision here is traced under. */
const ACTION = 'teleport';

/** What the realm answers a teleport it will not run. */
const REFUSALS: ReadonlySet<BlockType> = new Set([
  'command-no-effect',
  'sys-refused',
  'command-refused',
  'afraid-refused',
  'autocombat-refused'
]);
/**
 * The refusals of the command itself, true for the whole connection: not a
 * sysop, or a room the realm does not have (`sys-refused`, todo 766).
 * `command-refused` is the moment's (mortally wounded), so it is not kept.
 */
const KEPT: ReadonlySet<BlockType> = new Set(['command-no-effect', 'sys-refused']);

/** What the teleport reads, and the escape it leaves the character through. */
export interface FleeGotoParts {
  readonly tracker: Pick<
    CharacterTracker,
    'current' | 'pendingMoves' | 'hintTeleport' | 'noteFumbled'
  >;
  readonly queue: Pick<CommandQueue, 'enqueue'>;
  readonly travel: Pick<
    Travel,
    | 'escapeUnanswered'
    | 'followedIn'
    | 'leavingHarm'
    | 'landings'
    | 'teleportSent'
    | 'teleportRefused'
    | 'teleportLanded'
  >;
  readonly publisher: Pick<Publisher, 'noteSafety'>;
  readonly grounded: Pick<Grounded, 'down'>;
  /** A room that hurts every tick, which low health is taken out of as out of a fight. */
  readonly roomHazards: Pick<RoomHazards, 'hurtsHere'>;
  /** A monster here that swung lately: the fight of a run with auto-combat off (`dangerHere`). */
  readonly signs: Pick<FightSigns, 'monsterSwung'>;
}

/** What the session that built this answers for it. */
export interface FleeGotoSession {
  /** The automation settings as last loaded. */
  config(): AutomationConfig;
  /** The lineage the wire has told, which says the town teleport where no command is stated. */
  family(): RealmFamily | null;
  notice: NoticeSink;
}

export class FleeGoto implements SessionModule {
  private readonly tracker: FleeGotoParts['tracker'];
  private readonly queue: FleeGotoParts['queue'];
  private readonly travel: FleeGotoParts['travel'];
  private readonly publisher: FleeGotoParts['publisher'];
  private readonly grounded: FleeGotoParts['grounded'];
  private readonly roomHazards: FleeGotoParts['roomHazards'];
  private readonly signs: FleeGotoParts['signs'];
  /**
   * The teleport whose answer has not come: the command, why, the room it was
   * sent from, whether the byte has left, and by when. Only a block after the
   * send is its answer: a refusal before it answers something else.
   */
  private awaiting: {
    command: string;
    why: string;
    from: CharacterState['room'];
    /** When the fight was broken off for it: the sent clock it started. */
    at: number;
    sent: boolean;
    deadline: number;
    /** The echoes since the send, which pair a refusal with this command. */
    echo: EchoSince;
    /** Whether `break` went ahead of it: refused for the attack again, it is not sent a third time. */
    broke: boolean;
    /** The members this character led at the send, whom the realm drops as it lands. */
    led: readonly string[];
    /** The leader this character followed at the send, whose party the realm drops it from. */
    followed: string | null;
  } | null = null;
  /** How many walked escapes had landed when last looked (`Travel.landings`). */
  private landingsSeen = 0;
  /**
   * Where the last walked escape landed, while the character stands there:
   * the teleport stays off while that run is still clear. Rayzor ran east at
   * 26% into a room with no monster, his healer behind him, and teleported out
   * of the party from it (MajorBBS, 2026-12-11).
   */
  private readonly gotOut = new RunLanding();
  /** The retry floor, the retreat's own `cooldownMs`. */
  private lastAsked = 0;
  /**
   * The command the realm refused this connection. Not a sysop stays not a
   * sysop and a room the realm lacks stays missing, so it is said once and
   * not sent again until a reconnect or a different command.
   */
  private refused: string | null = null;
  /** A refusal already said this fight (no command stated), so it is said once. */
  private saidThisFight = false;

  constructor(
    parts: FleeGotoParts,
    private readonly session: FleeGotoSession
  ) {
    this.tracker = parts.tracker;
    this.queue = parts.queue;
    this.travel = parts.travel;
    this.publisher = parts.publisher;
    this.grounded = parts.grounded;
    this.roomHazards = parts.roomHazards;
    this.signs = parts.signs;
  }

  /** On connect and on leaving the realm: a teleport still unanswered is dropped out loud. */
  reset(): void {
    if (this.awaiting !== null) {
      this.session.notice(
        t('session.safety.teleportDropped', { command: this.awaiting.command }),
        'teleport'
      );
      this.decided(this.awaiting.why, false, t('session.safety.teleportDroppedReason'));
      this.travel.teleportRefused(this.awaiting.at);
    }
    this.awaiting = null;
    this.lastAsked = 0;
    this.refused = null;
    this.saidThisFight = false;
    this.landingsSeen = this.travel.landings;
    this.gotOut.drop();
  }

  /**
   * Below its floor in a fight, under a blow or in a room that hurts.
   * Called after `Travel.considerEscape` on the same line, which proposes no
   * run where this is `due`; a run still unanswered is waited for.
   */
  consider(state: CharacterState): void {
    const automation = this.session.config();
    const now = Date.now();
    // Ahead of the switch: turned off meanwhile, an unanswered one would hold the walk for good.
    if (this.awaiting !== null) {
      this.giveUpIfLate(now);
      return;
    }
    if (!this.switchedOn(state, automation)) return;
    this.readLanding(state, automation);
    const harmed = this.roomHazards.hurtsHere(state) !== null;
    if (!this.dangerHere(state, harmed, now)) {
      this.saidThisFight = false;
      return;
    }
    const fraction = this.lowEnough(state, automation, now);
    if (fraction === null || this.tracker.pendingMoves > 0) return;

    const why = t('session.safety.whyHealth', { percent: percentText(fraction) });
    // A room that hurts takes health wherever the run landed, so only a fight waits on it.
    if (!harmed && this.theRunGotOut(state, automation, why)) return;
    const command = this.command(automation);
    const refused = this.refusal(state, automation, command);
    if (refused !== null) {
      if (this.saidThisFight) return;
      this.saidThisFight = true;
      this.notGoing(why, refused);
      return;
    }
    this.go(state, automation, command, why);
  }

  /**
   * Whether the teleport is unanswered, or `consider` would send it on
   * `state` but for a move still unanswered. A walk's step waits on it
   * (`WalkerEvents.teleportDue`): the walker steps earlier on the same line,
   * so on a run the teleport found a move on the wire every time and waited
   * behind it. Yang ran with auto-combat off from 112 to 28 of 285 under
   * silver cobras that bit and followed, and nothing was weighed (OmniverseBBS,
   * 2026-12-16 15:59:05). A step behind the teleport is sent from a room the
   * character is leaving. Reads only: says, keeps and drops nothing.
   */
  due(state: CharacterState): boolean {
    if (this.awaiting !== null) return true;
    const automation = this.session.config();
    if (!this.switchedOn(state, automation)) return false;
    const now = Date.now();
    const harmed = this.roomHazards.hurtsHere(state) !== null;
    if (!this.dangerHere(state, harmed, now)) return false;
    if (this.lowEnough(state, automation, now) === null) return false;
    if (!harmed && this.gotOut.peek(state, automation.combat.mobRules) === 'clear') return false;
    return this.refusal(state, automation, this.command(automation)) === null;
  }

  /**
   * Whether no run is sent on `state` because the teleport goes instead
   * (`Travel.considerEscape`). A teleport unanswered past the run's own
   * `cooldownMs` no longer keeps the run back: the realm answers one in under
   * a second, and silence must not hold a character in the fight.
   */
  insteadOfRun(state: CharacterState): boolean {
    if (this.awaiting === null) return this.due(state);
    return Date.now() - this.awaiting.at < this.session.config().safety.retreat.cooldownMs;
  }

  /** The switch, automation and the realm: nothing below is weighed without all three. */
  private switchedOn(state: CharacterState, automation: AutomationConfig): boolean {
    return automation.safety.fleeGoto.enabled && automation.enabled && state.phase === 'in-game';
  }

  /**
   * A fight, a room that hurts every tick, a monster here that swung lately,
   * or one that followed the last run in, swung or not. A run with auto-combat off is never a fight on the state: each
   * room clears the attackers, and the monster that follows only walks in.
   */
  private dangerHere(state: CharacterState, harmed: boolean, now: number): boolean {
    return (
      harmed ||
      fightIsRunning(state) ||
      this.signs.monsterSwung(now, state) ||
      this.travel.followedIn(state)
    );
  }

  /** The health under the teleport's floor and the run's, off the ground and out of cooldown; else null. */
  private lowEnough(
    state: CharacterState,
    automation: AutomationConfig,
    now: number
  ): number | null {
    // The session's gate returns before this on the line path; the PvP path
    // and a test do not, and nothing is ever sent from the ground.
    if (this.grounded.down || state.mortallyWounded) return null;
    const fraction = healthFraction(state);
    if (fraction === null || fraction > automation.safety.fleeGoto.belowHealth) return null;
    // The tier below the retreat: never above its floor while it is on, and
    // never across its move, which is answered first.
    const retreat = automation.safety.retreat;
    if (retreat.enabled && fraction > retreat.belowHealth) return null;
    // And not across a step out of a room that hurts (`LeaveHarm`), which is answered first.
    if (this.travel.escapeUnanswered || this.travel.leavingHarm) return null;
    if (now - this.lastAsked < retreat.cooldownMs) return null;
    return fraction;
  }

  /** Why the teleport stays put with a party or for its command, or null where it goes. */
  private refusal(
    state: CharacterState,
    automation: AutomationConfig,
    command: string
  ): string | null {
    // It goes whether or not anything is taking the character anywhere (the
    // user, 2026-11-30); only a party keeps it, and only where the setting says so.
    if (!automation.safety.fleeGoto.inParty && withAParty(state)) {
      return t('session.safety.teleportInParty');
    }
    return this.commandRefusal(command);
  }

  /**
   * The leader's `@panic!`, let through (`StandingRemotes`): MegaMUD's manual
   * has the leader say it so *party followers* can *do the same*, so the
   * follower's own teleport goes at any health, whatever `inParty` says, since
   * the party it would keep is leaving. It does not wait on a move still out:
   * the leader goes now, and the realm runs what was sent in order. False,
   * said and traced, where no teleport can go: the switch off, no command, one
   * the realm refused, or on the ground. With automation off or out of the
   * realm it says nothing, as the hang-up asked next does (`Safety.mayAct`).
   */
  asked(why: string): boolean {
    const automation = this.session.config();
    const state = this.tracker.current;
    if (!automation.enabled || state.phase !== 'in-game') return false;
    if (this.awaiting !== null) return true;
    const command = this.command(automation);
    const refused = !automation.safety.fleeGoto.enabled
      ? t('session.safety.teleportSwitchedOff')
      : this.grounded.down || state.mortallyWounded
        ? t('session.safety.teleportOnTheGround')
        : this.commandRefusal(command);
    if (refused !== null) {
      this.notGoing(why, refused);
      return false;
    }
    this.go(state, automation, command, why);
    return true;
  }

  /** The teleport is on its way or not answered yet. */
  get unanswered(): boolean {
    return this.awaiting !== null;
  }

  /**
   * The teleport for a stopped lap whose room the client lost (`findingRoom`):
   * a town is a room it knows. Whether it went: only with the switch on, and
   * under the rules the one for low health has, a party's among them.
   */
  whenLost(why: string): boolean {
    const automation = this.session.config();
    const state = this.tracker.current;
    if (!this.switchedOn(state, automation) || this.awaiting !== null) return false;
    if (this.grounded.down || state.mortallyWounded || this.tracker.pendingMoves > 0) return false;
    const command = this.command(automation);
    const refused = this.refusal(state, automation, command);
    if (refused !== null) {
      this.notGoing(why, refused);
      return false;
    }
    this.go(state, automation, command, why);
    return true;
  }

  /** Why `command` cannot be sent, or null where it can: none stated, or one the realm refused this connection. */
  private commandRefusal(command: string): string | null {
    if (command.length === 0) return t('session.safety.teleportUnstated');
    return command === this.refused ? t('session.safety.teleportRefusedBefore', { command }) : null;
  }

  /** The stated command, else the family's town teleport, else nothing. */
  private command(automation: AutomationConfig): string {
    // Stated nowhere, stock MajorMUD's own `sys go sil` goes: the switch is on.
    const stated = automation.safety.fleeGoto.command;
    return stated.length > 0 ? stated : (townTeleportOf(this.session.family()) ?? '');
  }

  /** A walked escape has landed since last looked: the health and the room it landed with. */
  private readLanding(state: CharacterState, automation: AutomationConfig): void {
    const landings = this.travel.landings;
    if (landings === this.landingsSeen) return;
    this.landingsSeen = landings;
    this.gotOut.land(state, automation.combat.mobRules);
  }

  /**
   * Whether the teleport stays off because the run before it got out: still
   * in the room it landed in, nothing attacks, no monster is here and health
   * has not fallen since (`RunLanding`, the hang-up's own reading). Said
   * once. A monster that walks in, a blow or another room ends it.
   */
  private theRunGotOut(state: CharacterState, automation: AutomationConfig, why: string): boolean {
    const read = this.gotOut.read(state, automation.combat.mobRules);
    if (read !== 'clear') {
      this.gotOut.drop();
      return false;
    }
    if (this.gotOut.sayOnce()) this.notGoing(why, t('session.safety.runGotOut'));
    return true;
  }

  /** Said and traced: the teleport is not sent for `why`, because `refused`. */
  private notGoing(why: string, refused: string): void {
    this.session.notice(t('session.safety.teleportNot', { why, refused }), 'teleport');
    this.decided(why, false, refused);
  }

  /** Sends it: the sent clock, the notice, `@panic!` to the members, then the command. */
  private go(
    state: CharacterState,
    automation: AutomationConfig,
    command: string,
    why: string
  ): void {
    const now = Date.now();
    this.lastAsked = now;
    this.travel.teleportSent(now);
    // A command nobody stated is said to be the client's pick, so the log tells the two apart.
    const saying =
      automation.safety.fleeGoto.command.length > 0
        ? t('session.safety.teleporting', { command, why })
        : t('session.safety.teleportingTown', { command, why });
    this.session.notice(saying, 'teleport');
    const awaiting = {
      command,
      why,
      from: state.room,
      at: now,
      sent: false,
      deadline: now + tuning().session.retreatPatienceMs,
      echo: new EchoSince(command),
      broke: false,
      led: state.party.following === null ? partyMembers(state) : [],
      followed: state.party.following
    };
    this.awaiting = awaiting;
    // The members are told first: one emergency band, sent in the order proposed.
    const panic = panicCall(state, automation.party, why, () => this.stillWanted(awaiting));
    if (panic !== null) this.queue.enqueue(panic);
    this.send(awaiting);
  }

  /** Dropped at the send once it is settled or the character is down. */
  private stillWanted(awaiting: NonNullable<FleeGoto['awaiting']>): boolean {
    return this.awaiting === awaiting && !this.grounded.down;
  }

  /** The teleport into the emergency band, behind `break` in a fight, where stock MajorMUD refuses it. */
  private send(awaiting: NonNullable<FleeGoto['awaiting']>, refused = false): void {
    const stillWanted = (): boolean => this.stillWanted(awaiting);
    const { command, why } = awaiting;
    // Out of a fight (a room that hurts) there is no attack to end, unless the realm just said so.
    const brk = breakAhead(this.tracker.current, refused, {
      priority: 'emergency',
      coalesceKey: 'escape:teleport-break',
      reason: t('session.safety.teleportBreakReason', { why }),
      decision: 'teleport',
      stillWanted
    });
    if (brk !== null) {
      awaiting.broke = true;
      this.queue.enqueue(brk);
    }
    /*
     * Stock MajorMUD answers a town teleport with its echo and a bare prompt
     * and prints no room. Told where it lands, as a walk's portal step tells
     * it (`hintStep`), the tracker reads that prompt as the landing and the
     * room is asked for at once (`askLanding`). Unhinted, yang stood in the
     * Halls of the Dead for 15 seconds with the client attacking and looking
     * for a room to rest in from Rhudaur Town Centre (OCI, 2026-12-02).
     */
    const town = sysGoWayOf(this.session.family(), command);
    if (town !== null) this.tracker.hintTeleport(command, town.map, town.room);
    this.queue.enqueue({
      command,
      priority: 'emergency',
      coalesceKey: 'escape:teleport',
      reason: t('session.safety.teleportReason', { why }),
      decision: 'teleport',
      stillWanted,
      onSent: () => {
        awaiting.sent = true;
        awaiting.deadline = Date.now() + tuning().session.retreatPatienceMs;
      }
    });
    // Behind it, and read as the landing where no room is (`settle`).
    if (awaiting.led.length > 0) this.listParty();
  }

  /**
   * What the realm said back, read against the block that just applied.
   * `answering` is the command the realm's own echo says the lines after it
   * answer (`SessionManager.answering`), read since the send (`EchoSince`): a
   * refusal echoed against another command is that command's, and one with no
   * echo since the send is taken as this one's for this attempt without being
   * kept for the connection.
   */
  settle(block: Block, answering: string | null): void {
    const waiting = this.awaiting;
    if (waiting === null) return;
    // A death drops it sent or not: `stillWanted` keeps an unsent one off the wire.
    if (block.type === 'user-dies') {
      this.awaiting = null;
      this.session.notice(
        t('session.safety.teleportDropped', { command: waiting.command }),
        'teleport'
      );
      this.decided(waiting.why, false, t('session.safety.escapeKilled'));
      this.travel.teleportRefused(waiting.at);
      return;
    }
    if (!waiting.sent) return;
    const now = Date.now();
    /*
     * Landed blind or in the dark no room is read, and the party gone says it:
     * the realm drops a leader's party as the teleport lands. Rayzor landed
     * blind beside Yang, the teleport was given up as unanswered, and the lap
     * walked off without inviting Yang (MajorBBS, 2027-01-02 01:00:36 UTC).
     * Only once the realm has echoed it: a list before that answers for the
     * room being left, whose members may have teleported on the `@panic!`.
     */
    const partyGone =
      block.type === 'party-alone' && waiting.led.length > 0 && waiting.echo.reached;
    if (partyGone || landed(this.tracker.current.room, waiting.from)) {
      this.awaiting = null;
      this.travel.teleportLanded(waiting.from, now, waiting.led);
      this.askParty(waiting.followed);
      this.decided(waiting.why, true);
      return;
    }
    waiting.echo.heard(block, answering);
    // Refused, no room is coming: the landing the tracker was promised (`send`) is taken back.
    if (REFUSALS.has(block.type) && waiting.echo.answers) this.tracker.noteFumbled(waiting.command);
    /*
     * Stock MajorMUD refuses a teleport while the character's attack is on,
     * and a step into the next room does not end the attack. Unread, yang
     * waited `retreatPatienceMs` on it with every heal and swing stood down,
     * and died in the next round (OmniverseBBS, 2026-11-25). The attack is
     * ended and the teleport sent again at once, on the same sent clock; a
     * fight the client saw is already behind `break` (`send`), so this is the
     * attack it did not see.
     */
    if (block.type === 'autocombat-refused' && waiting.echo.answers && !waiting.broke) {
      waiting.sent = false;
      waiting.echo = new EchoSince(waiting.command);
      this.session.notice(
        t('session.safety.teleportBreaking', { command: waiting.command }),
        'teleport'
      );
      this.send(waiting, true);
      return;
    }
    if (REFUSALS.has(block.type) && waiting.echo.answers) {
      this.awaiting = null;
      if (KEPT.has(block.type) && waiting.echo.echoed) this.refused = waiting.command;
      this.travel.teleportRefused(waiting.at);
      this.session.notice(
        t('session.safety.teleportRefused', { command: waiting.command, answer: block.text }),
        'teleport'
      );
      this.decided(waiting.why, false, block.text);
      return;
    }
    this.giveUpIfLate(now);
  }

  /**
   * A follower's teleport takes it out of the leader's party and the realm
   * says nothing: Rayzor's `sys go sil` out of Soul's party (MajorBBS,
   * 2026-12-22) left him following Soul with no roster for 47 minutes, so no
   * `par` clock ran and he telepathed Soul `@wait` and refused to rest away.
   * The party listing is asked for on landing, and shows whether the character
   * is still in the party.
   */
  private askParty(followed: string | null): void {
    if (followed === null) return;
    this.session.notice(t('session.safety.teleportLeftParty', { leader: followed }), 'teleport');
    this.listParty();
  }

  private listParty(): void {
    this.queue.enqueue(partyListingIntent(this.session.config(), 'party-change', Date.now()));
  }

  private giveUpIfLate(now: number): void {
    const waiting = this.awaiting;
    if (waiting === null || now <= waiting.deadline) return;
    this.awaiting = null;
    // The cooldown runs from here, so a run has its turn before the same teleport goes again.
    this.lastAsked = now;
    this.travel.teleportRefused(waiting.at);
    const seconds = Math.round(tuning().session.retreatPatienceMs / 1000);
    this.session.notice(
      t('session.safety.teleportGaveUp', { command: waiting.command, seconds }),
      'teleport'
    );
    this.decided(waiting.why, false, t('session.safety.escapeUnanswered'));
  }

  private decided(because: string, acted: boolean, refused?: string): void {
    this.publisher.noteSafety({
      at: Date.now(),
      action: ACTION,
      because,
      acted,
      ...(refused === undefined ? {} : { refused })
    });
  }
}
