/**
 * Walking a loop, lap after lap, built on `Walker`: every leg is planned by
 * the navigation engine and walked one confirmed step at a time, and when a
 * leg ends this decides where to go next. A fight is waited out and the next
 * leg is planned from where the character stands. Any other failed leg is
 * counted, and `walk.failedLegs` in a row stop the loop, which `LoopRetry`
 * then tries again. Running away (`noteEscaped`), a trip to a shop and a lost
 * connection (`noteOffline`, `carry`) hold the lap, and a stop keeps its
 * place. `mudengine-automation` › `parts/loops.md`.
 */
import {
  arrivalDue,
  dueStop,
  NO_LOOP,
  expRateSince,
  retimed,
  splitStop,
  staysAt,
  type Loop,
  type LoopStop,
  type LoopExpected,
  type LoopNeed,
  type LoopProgress,
  type LoopStatus,
  type ResumedBy
} from '../../shared/loops';

export { NO_LOOP, type LoopProgress, type LoopStatus };
import { PILL_LEFT } from '../../shared/pills';
import { clockOf } from '../../shared/values';
import { isSaidBy, t } from '../app/i18n';
import {
  checkedExp,
  fightIsRunning,
  monstersHere,
  type CharacterState
} from '../../shared/character';
import {
  DEFAULT_CONFIG,
  holdsForVital,
  restUpTo,
  stillFor,
  resumeAfterManaRun,
  resumeAfterTeleportMana,
  resumeAtHealth,
  resumeAtMana,
  type HealthConfig,
  type MovementConfig,
  type WalkConfig
} from '../../shared/config';
import { expRateGraceMs } from '../../shared/walkChoices';
import { keepsMoving } from '../../shared/stillness';
import {
  afflictionHolding,
  type AfflictionHold,
  type NamedRoom,
  type WalkKind
} from '../../shared/walk';
import type { CarriedLap } from '../../shared/underway';
import type { DecisionKind } from '../../shared/decisionSettings';
import {
  asRoomReference,
  roomAddress,
  type NextDoor,
  type RoomId,
  type Route
} from '../../shared/world';
import { stoppedBefore } from '../../shared/stopShort';
import { refusedLegOf, type RefusedLeg } from '../../shared/refusedLeg';
import { describeBlock } from '../../shared/routeBlocks';
import { SheetWait } from './SheetWait';
import { tuning } from '../app/tuning';
import { manaFraction, percentText } from '../../shared/automation';
import type { SessionModule } from './Module';
import { LegSteps } from './LegSteps';
import { StopOptions } from './StopOptions';
import type { MobWait, MobWaited } from '../../shared/mobRules';
import { LoopArrival, type ArrivalPlanner } from './LoopArrival';
import { LoopFight, type LoopFightEvents } from './LoopFight';
import { LapPassing, type Passing, type PassingFigures } from './LapPassing';
import { LoopStay } from './LoopStay';
import { EmptyStand } from './EmptyStand';
import { wantsEmptyRoom } from './walk/RoomCommands';
import { BossKnock, type KnockWalk } from './BossKnock';
import { RefillLaps } from './RefillLaps';
import { StopClocks } from './StopClocks';
import type { SuppliesConfig, SupplyItem } from '../../shared/packConfig';
import { withLoopSupplies } from '../../shared/supplies';

/** A loop's supplies when it states none, or none runs: one array, compared by identity. */
const NO_SUPPLIES: readonly SupplyItem[] = [];

/**
 * The walk failures that are really location-trust failures — the character
 * is somewhere, the belief about where is what broke — and one `rm` answers
 * both. A refused exit or a shut door is *not* here: those are facts about
 * the route, and skipping the stop is the answer. Matched by key, never by a
 * word in the copy, which the user rewords at will (2026-09-25).
 */
const LOST = ['automation.walk.reasonAmbiguous', 'automation.walk.reasonTimeout'] as const;

/** What a lap waits for between legs. */
type LapVital = 'health' | 'mana';

export interface LoopEvents extends LoopFightEvents {
  /** Progress changed, so the renderer can redraw. */
  progress?(progress: LoopProgress): void;
  /**
   * The loop cannot plan because nobody knows where the character is. The
   * realm answers `rm` with exact coordinates, so whoever owns the queue asks
   * — and the loop retries when the answer lands, instead of dying of a fact
   * one command away.
   */
  locate?(): void;
  /**
   * When the lap stops for earning too little: where would earn more, in a
   * sentence, or null when nothing within reach is known to. Asked once, at
   * the stop, so the reason says what to do rather than only what happened.
   */
  betterSpot?(): string | null;
  /**
   * The player started this lap and the character is now standing on it: the
   * first room of the loop reached after Start or play, a stop or a room of a
   * leg between two. Once per press, and not again for a carried lap that had
   * already reached the loop. See `beginLap`. `roomName` is the room it is in.
   */
  lapBegun?(roomName: string): void;
  /**
   * The lap fights, so auto-combat goes on: when the lap begins (`lapBegun`'s
   * moment) and at the first stop reached each time it comes round. Turned off on the
   * way out or partway round, it is off only until then (the user, 2026-10-08).
   */
  wantsCombat?(): void;
  /** What takes health in the room the character stands in, named, or null (`RoomHazards.hurtsHere`). */
  roomHurts?(state: CharacterState): string | null;
  /** A leg the plan refused, for the capture to keep (`RefusedLeg`). */
  legRefused?(leg: RefusedLeg): void;
  /**
   * What a leg into or out of a stop with a clock waits for before it is walked
   * (`LegFetch`). `held` takes the errand (`noteErrand`), and the leg is planned
   * again once it is given back. Unanswered is `go`.
   */
  legNeeds?(leg: Route, to: RoomId): LegNeeds;
  /**
   * Whether a shopping trip for the supplies list set off ahead of the next
   * leg. It takes the errand (`noteErrand`). Unanswered is no.
   */
  shopsFirst?(): boolean;
  /** A leg the walker took, planned from this room; null where the client could not place it. */
  legPlanned?(from: RoomId | null): void;
  /** The lap stopped on `walk.failedLegs` failed legs, said already; `reason` is the stop's. */
  gaveUp?(reason: string): void;
  /** Whether nothing will try that lap again (`LoopProgress.gaveUp`). Unanswered is no. */
  givenUp?(): boolean;
  /**
   * Arrived at a stop, before its dwell: its `commands` go out and a stash
   * point hides what is marked (issue 11). Whatever holds the lap for that
   * takes the errand (`noteErrand`), as a supply trip does.
   */
  arrivedAt?(stop: LoopStop): void;
  /** The lap stopped, for whatever it had started at a stop to be put down. */
  stopped?(): void;
  /** A loop with supplies of its own started or stopped: the settings are laid again (`laidOver`). */
  suppliesChanged?(): void;
}

/** Whether a leg may be walked, waits for a trip that has the lap, or is given up as `why`. */
export type LegNeeds = { kind: 'go' } | { kind: 'held' } | { kind: 'refused'; why: string };

/** The leg is being planned on the route worker: asked again a beat later, it is the answer. */
export interface LegPlanning {
  readonly planning: true;
  /** Its steps once planned, for `LoopArrival`: null for no way, undefined where it was not planned. */
  readonly steps: Promise<number | null | undefined>;
}

function stillPlanning(leg: Route | string | LegPlanning): leg is LegPlanning {
  return typeof leg !== 'string' && 'planning' in leg;
}

export interface LoopPlanner {
  /**
   * A route from where the character is to this stop, planned as `kind`, or a
   * reason there is none; going round `avoided` where another way exists.
   */
  routeTo(
    stop: { name: string; at: { map: number; room: number } | null },
    kind: WalkKind,
    avoided: ReadonlySet<RoomId>
  ): Route | string | LegPlanning;
  /**
   * Hand a route to the walker, re-planned as `kind`, its steps timed to the
   * rounds with `offRounds`. Returns the walker's refusal, or null.
   */
  walk(route: Route, kind: WalkKind, whileFighting: boolean, offRounds: boolean): string | null;
  /** End the leg being walked where the character stands, for `reason`; its `ended` still comes. */
  standStill(reason: string): void;
  /** Whether the character stands on the lap's own leg from `from` to `to`, planned by distance. */
  onLeg(from: RoomId, to: RoomId): boolean;
  /**
   * Whether a move this client sent is still waiting for the room it reaches.
   *
   * While one is, the room every other method here reads is the one the
   * character is *leaving*, so nothing may be planned from it. Asked of the
   * tracker rather than of the walker because it counts every move, not only
   * a route's — the leg the last walk had already sent when combat stopped it
   * is exactly the one that matters.
   */
  moveInFlight(): boolean;
  /**
   * Whether a `rest` is on the wire with its answer still to come.
   *
   * The same kind of fact as a move in flight and refused for the same reason
   * (todo 14): a rest and the next leg were decided in the same tick, both
   * correctly, and the step undid the rest a millisecond later. Bounded by the
   * window itself (`Recovery.restInFlight`), so the lap waits a beat at most.
   */
  restInFlight(): boolean;
  /** Whether the character is standing in the stop already. */
  here(stop: { name: string; at: { map: number; room: number } | null }): boolean;
  /**
   * Which room a stop names, or null when the realm cannot settle it.
   *
   * For drawing only — `routeTo` resolves the same stop again when the lap
   * reaches it and is the one that reports a refusal. Asked once per run
   * rather than per publish: an unqualified stop name is a search of the
   * realm's room index, and progress is republished several times a minute.
   */
  roomOf(stop: { name: string; at: { map: number; room: number } | null }): RoomId | null;
  /**
   * The room the character is standing in, as an address, or null while the
   * client cannot place it.
   *
   * Read at the moment a lap stops, and for that alone: what `startMoving`
   * asks before walking a lap back is how far the character has *wandered*,
   * and the baseline that question is measured against is where it stood when
   * the lap stopped. See `strayedFrom`.
   */
  hereNow(): RoomId | null;
  /**
   * Whether some other walk is running this character right now.
   *
   * Only the `retreated` hold reads it, and only to decide when to let go: a
   * `safe-haven` escape walks the character home *while the loop is held*, and a
   * hold released mid-route would hand the walker a second route and abandon
   * the first one silently. `moveInFlight` does not answer this — it is false
   * in the beat between two steps of that walk.
   */
  walking(): boolean;
  /**
   * Whether the character is on the ground (`Grounded.down`). The lap's own
   * timers — the dwell, the locate retry, the rest's beat — plan and walk on
   * a clock, and a character down is handed no state to hold them with
   * (todo 760); `MoveCommand` refuses every step there.
   */
  onTheGround(): boolean;
  /**
   * When this character last killed the boss living in each of these rooms, by
   * index into `rooms`; a room with no boss, or none killed, is left out. The
   * fight log keeps it across a restart, which `clearedAt` does not (a loop
   * with bosses on it, the user, 2026-12-18). Absent where there is no log.
   */
  killedAt?(rooms: readonly (RoomId | null)[]): Promise<ReadonlyMap<number, number>>;
  /**
   * The room next door the lap steps to and back from while it waits for the
   * boss living in `room` (`BossKnock`); null where `room` has no boss or no
   * room is one move out and one move back. Absent, the lap stands and waits.
   */
  stepOut?(room: RoomId): NextDoor | null;
  /** What a room is worth fighting in, for a loop's `passBelow`; absent, no room is passed for it. */
  passing?: PassingFigures;
}

export class LoopRunner implements SessionModule {
  private loop: Loop | null = null;
  /**
   * The last run number handed out, and the run the lap last started is:
   * what tells one run of a loop from the next of the same name.
   */
  private runsGiven = 0;
  private run = 0;
  /**
   * Where each of this run's stops is, by stop index — resolved once at
   * `start`, so a stop the realm cannot place stays null for the run and is
   * simply not drawn. Parallel to `loop.stops`, so stepping on and `reverse`
   * move the index over it without invalidating anything.
   */
  private stopRooms: Array<RoomId | null> = [];
  /** The loop's avoided, restless and peaceful rooms, resolved with `stopRooms`. */
  private readonly options = new StopOptions();
  /** At a `rest: full` stop, held until health and mana are at their Rest To lines (Rest Up Here). */
  private restingUp = false;
  /** What a Rest Up Here stop or the wait after a run is short of (`LoopProgress.need`); null until a statline says. */
  private waitsFor: LoopNeed | null = null;
  /** The leg under way stops a step short of a `stopBefore` stop. */
  private stoppingBefore = false;
  /** The stop the lap last stopped short of, so Resume walks into it rather than stopping again. */
  private passedBefore: number | null = null;
  /** The restless stop last said as not rested at, so it is said once a visit. */
  private saidRestless: string | null = null;
  private index = 0;
  /** Steps each leg took as walked, for the Loop card's load line (`LoopProgress.legSteps`). */
  private readonly legs = new LegSteps();
  private forward = true;
  private laps = 0;
  /** The lap came round since the last stop reached: the next one turns combat on. */
  private cameRound = false;
  /**
   * When each stop was last **left cleared**, keyed by the stop's own room
   * text, against the clock a stop may state (`LoopStop.every`, todo 15).
   *
   * Left, not entered: the room makes monsters again from the moment the last
   * one died, so entering it is the wrong end of the visit — a fight that ran
   * two minutes would otherwise start the clock two minutes early and send the
   * lap back to an empty room.
   *
   * **A lap that found the room empty resets nothing**, so the entry stays as
   * it was and the stop keeps coming up due. That is the cautious reading and
   * it is deliberate: an empty visit means the clock was wrong or somebody
   * else took the kill, and writing *now* into it would sit the character out
   * of a lair that is standing. Except on a clock longer than
   * `loop.emptyRecheckSeconds` (a boss's hours): that stop is looked at again
   * after the recheck, since walking out every lap to a boss somebody else
   * killed costs most of the lap.
   *
   * Kept across a stop and a resume, like the lap's place: the rooms have gone
   * on regenerating while the player was away, and the elapsed time is exactly
   * what says so. Cleared with the run (`reset`) and with the realm.
   */
  private clearedAt = new Map<string, number>();
  /**
   * Whether anything was in the room during this visit to the current stop.
   *
   * Half of *cleared*: the other half is the room being empty when the lap
   * leaves. A room that was empty the whole time was not cleared by this
   * character and must not reset its clock.
   */
  private sawMonster = false;
  /**
   * Whether the room was clear the last time this lap looked at the stop it is
   * standing in. The other half of *cleared*; see `noteLeaving`.
   */
  private roomClear = false;
  private failures = 0;
  private status: LoopStatus = 'idle';
  /** The supplies `laidOver` last laid, so a change of loop is told once (`suppliesChanged`). */
  private laid: readonly SupplyItem[] = NO_SUPPLIES;
  private reason: string | null = null;
  /**
   * Stopped by the party's wait (`party-wait`), which lives in this process
   * alone and walks on when the party is back. So the record and a dropped
   * link carry the lap as running, and the next connection's wait stops it
   * again for whoever is still away (Rayzor, 2026-12-05: stopped for Yang at a
   * reconnect, restarted, and stood six hours after Yang had rejoined).
   */
  private heldForParty = false;
  private lingerUntil = 0;
  private waiting = false;
  /** Staying put on purpose, rather than waiting out a fight. */
  private lingering = false;
  /** The waits a `stay` stop brings: how long each dwell is, when it is over, and the fight it leaves. */
  private readonly stay = new LoopStay();
  /** Ends the plain stand at a stop whose room read empty (`EmptyStand`). */
  private readonly emptyStand = new EmptyStand();
  /** Steps out of a boss's room and back in while the lap waits there past its clock. */
  private readonly knock = new BossKnock({
    now: () => this.now(),
    here: () => this.planner.hereNow(),
    held: () => this.knockHeld(),
    walkTo: (room, name) => this.knockWalk(room, name),
    notice: (message) => this.events.notice?.(message)
  });
  private readonly arrival = new LoopArrival();
  private readonly clocks = new StopClocks();
  private readonly refillLaps = new RefillLaps();
  private readonly passing: LapPassing;
  /** The fight log's answer for the bosses' clocks, while it is awaited (`seedClocks`). */
  private seeding: Promise<void> | null = null;
  /**
   * The leg the lap has the walker on, to the stop's room (null: unplaced),
   * until the walk ends; `runs` names the stop where the loop runs it
   * (`Loop.runToBosses`).
   */
  private leg: { to: RoomId | null; runs: string | null } | null = null;
  /** The stop the lap last arrived at, which a leg leaves from (`runToBosses`); null before the first. */
  private leftFrom: number | null = null;
  private fighting = false;
  /** Whether the fight around the lap holds it. */
  private readonly fight: LoopFight;
  /** Consecutive locate requests without a plan; bounded by MAX_LOCATES. */
  private locates = 0;
  /** The wait for an unread fact a leg is blocked on (`SheetWait`). */
  private readonly sheetWait = new SheetWait();
  /**
   * A locate is out: while the character is unplaced only its answer (the
   * character placed) or the backstop timer re-plans, never the next status
   * line (todo 759). Ends with the timer, so every path that puts the timer
   * down ends it too.
   */
  private asked = false;
  /** Holding for health; see `health.restBelow`. */
  private hurt = false;
  /** Holding for mana, `restBelowMana` to `restToMana` (todo 825). */
  private drained = false;
  /** Holds that stood through a stop or a lost connection, which took their pill, to say again. */
  private readonly holdUnsaid = new Set<LapVital>();
  /**
   * Holding for a stated affliction — blind, held, poisoned or confused —
   * between legs; see `afflictionHolding`. The walker holds the step *within*
   * a leg on the same predicate, so the two cannot disagree about whether to
   * move.
   */
  private afflicted: AfflictionHold | null = null;
  /**
   * When the hold above began, whichever affliction it is for. Null otherwise.
   *
   * The lap needs the bound `Holds.holdForAffliction` takes for the same
   * reason and cannot borrow it: the walker's probe is the step it re-sends,
   * and a lap held **between** legs is walking nothing to probe with. So the
   * release here is a release into the next leg, whose first step is that
   * probe — and whose own hold takes a fresh window if the server refuses it.
   *
   * **Every condition, not just `held`** (todo 23, 2026-09-12). The bound was
   * written for `held` and the argument never depended on which condition it
   * was: any stated affliction whose *ending* the client cannot read holds the
   * lap for ever. Measured — a poisoned character stood at full health in a
   * cave for two and a half minutes and would have stood there all night,
   * because the poison's wear-off was being read as a spell buff ending. The
   * pattern bug is fixed above; **this is the bound that would have made it a
   * pause rather than a deadlock**, and it holds for the next ending nobody
   * has captured yet.
   *
   * `tuning.walk.heldFallbackMs` is the one statement of the figure; the rule
   * is written twice because what the two do with it differs. See the key.
   */
  private heldSince: number | null = null;
  private movement: MovementConfig = DEFAULT_CONFIG.automation.movement;
  private walk: WalkConfig = DEFAULT_CONFIG.automation.walk;
  /**
   * Where the experience rate is measured from, for `walk.minExpPerHour` —
   * the lap's start, its resume, or its return from a lost connection,
   * whichever was last. Its own anchor rather than `startedAt` / `expAtStart`,
   * which the card draws as *running for* and *experience made* over the
   * whole lap: an hour offline would otherwise read as an hour at no
   * experience and stop a lap that was working. Null while the figure the
   * rate needs has never been read.
   */
  private rateSince: { at: number; exp: number } | null = null;
  /**
   * The anchor is owed: set by `noteOnline`, which has no state to anchor on,
   * and by an anchor taken while the experience was unchecked. The next
   * `onCharacter` with a checked figure takes it.
   */
  private reanchor = false;
  /**
   * Holding because the character ran away; see `noteEscaped`.
   *
   * Its own flag rather than `hurt`, because the two clear on different facts:
   * an escape at full health is under no threshold at all, so the health hold
   * would let go on the very next status line and walk the lap back into the
   * room it just ran out of.
   */
  private escaped = false;
  private escapedAt = 0;
  /**
   * The end of a player's PvP window when a player's attack was the reason
   * (todo 78): the lap stays held until then, whatever the settle says. 0 is
   * none. Each later blow pushes it on (`notePvpWindow`).
   */
  private escapedUntil = 0;
  /** The mana share the run went under, 0 for never (`manaRunFloor`). */
  private escapeManaFloor = 0;
  /** Whether the hold also waits for mana to reach the rest limit (`fleeGoto.resume`). */
  private escapeToLimits = false;
  /** Whether this hold's wait for mana has been said; once per run. */
  private manaWaitSaid = false;
  /**
   * Holding because the pack ran short and `Supplies` is walking the
   * character to a shop; see `noteErrand`. Its own flag for the reason
   * `escaped` is: it clears on a different fact — the errand ending — and
   * on none of the ones the other holds watch.
   */
  private errand = false;
  /**
   * Holding because the connection went; see `noteOffline`.
   *
   * Its own flag for the reason the two above are: it clears on one fact —
   * the character back in the realm and placed — and on none of the ones the
   * other holds watch. Set for a stopped loop too, so a `resume` pressed while
   * the socket is down plans nothing into it; only a running loop *reports*
   * the hold, because a stopped loop is not waiting for anything.
   */
  private offline = false;
  /**
   * Where the character stood when this lap stopped, and null while it is
   * running or the client could not place it.
   *
   * The baseline for `SessionManager.startMoving`'s wander question. A lap's
   * legs are short *by construction* only once the lap is being walked: the
   * first leg of a lap three maps away is a journey, and so is the leg to a
   * stop the loop builder put across the realm. Measuring the absolute
   * distance to the stop it is heading for therefore asked *this character has
   * wandered a long way* of a character that had not moved an inch — the lap
   * was stopped and started again from the same room, which is the ordinary
   * way to take a breath mid-leg.
   *
   * So the lap measures what the route measures: how much further away the
   * character is now than it was when the movement stopped. Recorded as the
   * room rather than as a distance, because the distance costs a search of the
   * realm and a stop is not always a person pressing a button — a fight giving
   * up stops a lap too — while the press that reads it is always a person.
   */
  private stoppedIn: RoomId | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** When this run started, and what the character's experience read then. */
  private startedAt: number | null = null;
  private expAtStart: number | null = null;
  /** What the hunt that started this run expected of it (`expect`), cleared by the next start. */
  private expected: LoopExpected | null = null;
  /**
   * When this run first stood on the loop since the player last pressed Start
   * or play, or null while it is still walking out to it. See `beginLap`.
   */
  private lapBegunAt: number | null = null;
  /** The player ran to the loop: until it is reached (`beginLap`), nothing on the way in is fought. */
  private runsIn = false;
  /** The room a run to the loop fights in, since the way on works only with no monster there. */
  private clearingIn: RoomId | null = null;
  /** The last room `beginIfOnLoop` found off this loop; forgotten with `stopRooms`. */
  private offTheLoopIn: RoomId | null = null;
  /**
   * Where a loop holds still for health, and where it walks on again.
   *
   * Nothing stopped the loop marching a 6% character through lairs that
   * attack on sight —
   * measured live. Holding still is what lets `automation.health` rest where
   * the character stands. A hysteresis pair, so a heal that nudges past the
   * floor does not resume a march that dips straight back under it; constants
   * (35% / 70%) until 2026-08-29, and `automation.health` now, because a
   * squishy caster and a tank want different floors. Unknown maxima hold
   * nothing: unknown is not low, the rule every threshold here follows.
   */
  private health: HealthConfig = DEFAULT_CONFIG.automation.health;

  constructor(
    private readonly planner: LoopPlanner,
    private readonly events: LoopEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {
    this.passing = new LapPassing(planner.passing);
    this.fight = new LoopFight(events, now, (state) => this.onSignsLapsed(state));
  }

  /** Applies a config load or reload. Takes effect on the next status line. */
  configure(
    health: HealthConfig,
    movement: MovementConfig = this.movement,
    walk: WalkConfig = this.walk
  ): void {
    this.health = health;
    this.movement = movement;
    this.walk = walk;
  }

  /**
   * A number for a start that may be held before it goes (`Travel.startLoop`,
   * while a stopper is bought): the lap it starts, whenever that is, is this
   * run, and a lap anyone else starts meanwhile is another.
   */
  reserveRun(): number {
    this.runsGiven += 1;
    return this.runsGiven;
  }

  /** Which run the lap last started is; 0 before any. */
  get lapRun(): number {
    return this.run;
  }

  /** What the running loop keeps in the pack (`Loop.supplies`); none while no loop runs. */
  private get supplies(): readonly SupplyItem[] {
    return this.status === 'running' ? (this.loop?.supplies ?? NO_SUPPLIES) : NO_SUPPLIES;
  }

  /**
   * The character's settings with the running loop's supplies laid over them
   * (`withLoopSupplies`), as the session's `configure` lays them; a loop
   * started or stopped with rows of its own asks for that again
   * (`suppliesChanged`).
   */
  laidOver<T extends { supplies: SuppliesConfig }>(config: T): T {
    this.laid = this.supplies;
    return withLoopSupplies(config, this.laid);
  }

  get progress(): LoopProgress {
    const running = this.status === 'running';
    return {
      status: this.status,
      name: this.loop?.name ?? null,
      stop: this.loop ? this.index + 1 : 0,
      stops: this.loop?.stops.length ?? 0,
      stopName: this.stopName(),
      remainingStops: this.remainingStops(),
      // Every stop, named, in order, including the ones no room could be found
      // for, because the lap the player wrote is the lap they want to read.
      everyStop: this.everyStop(),
      laps: this.laps,
      reason: this.reason,
      gaveUp: this.status === 'stopped' && this.events.givenUp?.() === true,
      // Only a running loop is *held*; a stopped one is not waiting for
      // anything, whatever the last status line said. Offline first: the
      // character is not in the realm, so nothing the others say is current.
      hold: running
        ? this.offline
          ? 'offline'
          : this.fighting
            ? 'fight'
            : // Over the pools, which are not read again until it is over.
              this.afflicted !== null
              ? this.afflicted
              : this.hurt || this.restingUp
                ? 'health'
                : this.drained
                  ? 'mana'
                  : this.escaped
                    ? 'retreated'
                    : this.errand
                      ? 'errand'
                      : /*
                         * Asked of the planner rather than latched (todo 14).
                         *
                         * A flag would have to be cleared on every path that ends
                         * the wait, and there are five: the timer, `onCharacter`
                         * planning the leg the moment the rest lands, `stop`,
                         * `resume` and `reset` — four of which call
                         * `clearTimer` and so kill the only thing that would have
                         * cleared it. The window is the fact; reading it is
                         * always true and never stale.
                         */
                        this.planner.restInFlight()
                        ? 'resting'
                        : this.sheetWait.holds(this.now())
                          ? 'unread'
                          : null
        : null,
      need: running && !this.offline && !this.fighting ? this.needNow() : null,
      startedAt: this.startedAt,
      expAtStart: this.expAtStart,
      reached: this.lapBegunAt !== null,
      forward: this.forward,
      bounce: this.loop?.bounce ?? false,
      expected: this.expected,
      rateFrom: this.rateSince,
      rateGraceMs: expRateGraceMs(this.walk),
      legSteps: this.legs.steps,
      wait: running ? this.stay.current : null
    };
  }

  /** What the lap's hold waits for, in `progress.hold`'s order. */
  private needNow(): LoopNeed | null {
    if (this.afflicted !== null) return null;
    if (this.hurt) return { why: 'health', to: this.resumeAt() };
    if (this.restingUp) return this.waitsFor;
    if (this.drained) {
      const margin = tuning().loop.resumeMarginWhenUncapped;
      return { why: 'mana', to: resumeAtMana(this.health, margin) };
    }
    return this.escaped ? this.waitsFor : null;
  }

  /** Publishes only a change: this runs on every status line of a wait. */
  private waitFor(need: LoopNeed): void {
    if (sameNeed(need, this.waitsFor)) return;
    this.waitsFor = need;
    this.publish();
  }

  /** The hunt's expectation for the run it started, shown with the run (todo 127). */
  expect(expected: LoopExpected | null): void {
    if (this.status === 'idle') return;
    this.expected = expected;
    this.publish();
  }

  /**
   * The lap running takes another loop's stops, their clocks and lingers,
   * where it is on the same rooms (`retimed`): an order for the same spot
   * priced again at the realm's speed (2026-10-06). Its order, its place, its
   * name and every room's last clearing are kept. False where nothing runs or
   * the rooms differ.
   */
  retime(loop: Loop): boolean {
    const next = this.loop === null || this.status !== 'running' ? null : retimed(this.loop, loop);
    if (next === null) return false;
    this.loop = next;
    this.loadOptions(next);
    this.publish();
    return true;
  }

  /**
   * Start looping, as `run` where the caller reserved one, running the way to
   * the loop with `runsIn`. Returns a refusal, or null once it is running.
   */
  start(loop: Loop, state: CharacterState, run = this.reserveRun(), runsIn = false): string | null {
    if (state.phase !== 'in-game') return t('automation.loops.refusalNotInRealm');
    this.run = run;
    this.runsIn = runsIn;
    this.clearingIn = null;
    this.loop = loop;
    this.stopRooms = this.roomsOf(loop);
    this.passing.reset();
    this.clocks.reset();
    this.refillLaps.reset();
    this.leg = null;
    this.leftFrom = null;
    this.seedClocks(loop, run);
    this.loadOptions(loop);
    this.passedBefore = null;
    this.offTheLoopIn = null;
    this.legs.reset();
    this.legs.seen(state.room.arrival);
    this.laps = 0;
    this.cameRound = false;
    this.failures = 0;
    this.locates = 0;
    this.sheetWait.reset();
    this.hurt = false;
    this.drained = false;
    this.afflicted = null;
    this.heldSince = null;
    this.escaped = false;
    this.offline = false;
    this.stoppedIn = null;
    this.forward = true;
    this.reason = null;
    this.heldForParty = false;
    this.status = 'running';
    this.lingerUntil = 0;
    this.lingering = false;
    this.stay.forget();
    this.fight.forget();
    /*
     * Read from the state handed in, never carried over: this used to be
     * whatever the last run left behind, and — worse — a loop *started* in
     * the middle of a fight never read it at all, planned its first leg
     * immediately, and the walker stepped out of the fight (captured live,
     * 2026-09-01). The room is cleared first: `advance` holds while this is
     * true, auto-combat is what does the clearing, and `onCharacter` walks on
     * when the server says `*Combat Off*` — the same wait a fight that stops
     * a walk mid-loop has always been given.
     */
    this.fighting = fightIsRunning(state);
    this.startedAt = this.now();
    // The lap has not begun until the character is standing on the loop, which
    // may be a walk away. `beginLap` is the one place that decides it has.
    this.lapBegunAt = null;
    // Null stays null until a checked figure arrives (`anchorPending`):
    // experience made is only ever a difference between two numbers the
    // client had, never a difference from zero.
    this.expAtStart = checkedExp(state);
    this.anchorRate(state);
    this.expected = null;
    // From the stop stood in: starting at the top of the list would walk the
    // character back past everything it is standing next to.
    this.index = this.joining(loop).stop;
    this.events.notice?.(
      t('automation.loops.started', { loopName: loop.name, stopCount: loop.stops.length }),
      'loop-advance'
    );
    // A `stay` nothing would end is walked as an ordinary stop, and said.
    for (const stop of loop.stops) {
      if (stop.stay && !staysAt(stop, loop.stops)) {
        this.events.notice?.(t('automation.loops.stayIgnored', { room: splitStop(stop).name }));
      }
      if (loop.byRefill === true && stop.every === undefined)
        this.events.notice?.(t('automation.loops.refillSkips', { room: splitStop(stop).name }));
    }
    this.beginIfOnLoop(state);
    this.holdForVitals(state);
    this.publish();
    return this.advance(true);
  }

  /**
   * Stops the lap where it is, whoever asked and whatever the reason.
   *
   * **The loop and its place round it are kept**, which is what folded
   * `pause` into this method (2026-09-11): a stop is a pause that may or may
   * not be permanent, so `resume` picks the very same lap up at the very same
   * stop from wherever the character has got to since. Nothing is decided
   * while stopped — `onCharacter` and `onWalkEnded` both return on anything
   * but `running` — and the dwell is put down, because a lap that is not
   * running is not between stops.
   *
   * The leg being walked is the caller's to end: the runner never touches the
   * walker directly, and a leg left walking under a stopped loop would arrive
   * and dwell as though nothing had happened. `SessionManager.stopMoving` is
   * the one path that does both.
   */
  stop(reason: string, decision?: DecisionKind): void {
    if (this.status !== 'running') {
      // Stopped for any other reason over the party's wait, the lap is stopped for good.
      if (decision !== 'party-wait') this.release(reason);
      return;
    }
    this.clearTimer();
    this.fight.forget();
    this.knock.forget();
    this.leg = null;
    // Before anything else moves: where the character is standing *now* is the
    // baseline the resume measures its wander against. See `stoppedIn`.
    this.stoppedIn = this.planner.hereNow();
    this.legs.stopped();
    this.status = 'stopped';
    this.reason = reason;
    this.heldForParty = decision === 'party-wait';
    this.errand = false;
    this.offline = false;
    this.lingering = false;
    this.restingUp = false;
    this.stoppingBefore = false;
    this.waiting = false;
    this.stay.forget();
    this.events.stopped?.();
    this.events.notice?.(t('automation.loops.stopped', { reason }), decision);
    this.publish();
  }

  /**
   * Something that outranks the stop restates why the lap is not moving.
   *
   * `stop` is idempotent on purpose — the second press of a control is not a
   * new thing going wrong, and a route asked for while the lap is already
   * stopped must not say so again — but a **death** is neither of those: it is
   * a different and more important fact about why nothing is moving, arriving
   * after the stop that is on screen. Without this the card read *Soul asked
   * the party to wait* under a character lying in a temple.
   *
   * Only for a lap that is already stopped; a running one is `stop`'s.
   */
  restate(reason: string): void {
    if (this.status !== 'stopped') return;
    if (this.reason === reason) {
      this.release();
      return;
    }
    this.heldForParty = false;
    this.reason = reason;
    this.events.notice?.(t('automation.loops.stopped', { reason }));
    this.publish();
  }

  /**
   * The party's wait let go of the stopped lap without walking it on: a
   * person's Stop, a route of their own, a safety hangup. It stays stopped,
   * and the record says so, so no relaunch or reconnect starts it again. `why`
   * is what the person did instead, which the stop then gives as its reason.
   */
  release(why: string | null = null): void {
    if (!this.heldForParty) return;
    if (why !== null && why !== this.reason) {
      this.restate(why);
      return;
    }
    this.heldForParty = false;
    this.publish();
  }

  /**
   * Walks on from wherever the character actually is.
   *
   * Planned afresh rather than from where the stop left it — the same
   * recovery a fight gets — because a stopped character may have been walked,
   * run or teleported in the meantime, and a route from a room it is not in
   * is the desynchronisation the walker exists to refuse. How far it has
   * wandered is `SessionManager.startMoving`'s question, not this one's: the
   * runner plans a leg, and whether a leg that long is what the player meant
   * is a decision only the player can make.
   */
  resume(state: CharacterState, by: ResumedBy): string | null {
    if (this.status !== 'stopped' || !this.loop) return t('automation.loops.refusalNotStopped');
    if (state.phase !== 'in-game') return t('automation.loops.refusalNotInRealm');
    this.status = 'running';
    this.reason = null;
    this.heldForParty = false;
    this.stoppedIn = null;
    this.fighting = fightIsRunning(state);
    // The player asked for the lap back, which outranks the beat an escape takes.
    this.escaped = false;
    this.holdUnsaid.add('health').add('mana');
    // And outranks an errand: whoever owns it hears the walk superseded.
    this.errand = false;
    this.sheetWait.reset();
    // Play is a start for the Combat Stats card (todo 02): the first room of
    // the loop reached from here resets it, as it does after Start. See `ResumedBy`.
    if (by === 'player') this.lapBegunAt = null;
    this.seedClocks(this.loop, this.run);
    this.beginIfOnLoop(state);
    // A pause of any length is not a lap earning nothing.
    this.anchorRate(state);
    this.events.notice?.(t('automation.loops.resumed'));
    this.holdForVitals(state);
    this.publish();
    return this.advance(false);
  }

  /**
   * Starts the experience-rate measurement over from this moment, or from the
   * first state whose experience is checked (`checkedExp`), which `onCharacter`
   * waits for while `reanchor` is set. See `rateSince`.
   */
  private anchorRate(state: CharacterState): void {
    const exp = checkedExp(state);
    this.rateSince = exp === null ? null : { at: this.now(), exp };
    this.reanchor = exp === null;
  }

  /**
   * Takes the anchor, and the lap's starting experience where it has none,
   * from the first checked figure. Published when either moves, an anchor
   * dropped included, since the card reads both.
   */
  private anchorPending(state: CharacterState): void {
    const rateSince = this.rateSince;
    const expAtStart = this.expAtStart;
    if (this.reanchor) this.anchorRate(state);
    if (this.expAtStart === null) this.expAtStart = checkedExp(state);
    if (this.rateSince !== rateSince || this.expAtStart !== expAtStart) this.publish();
  }

  /**
   * Whether the lap's experience rate has fallen under `walk.minExpPerHour` —
   * MegaMUD's `MinExpRate`, judged only once `walk.expRateGraceMinutes` have
   * passed since the anchor, because the first minutes of any lap are the walk
   * to the first lair. Returns the rate when it has, and null otherwise; an
   * unread experience figure is never a low one.
   */
  private rateUnderFloor(state: CharacterState): number | null {
    const floor = this.walk.minExpPerHour;
    if (floor <= 0 || this.status !== 'running') return null;
    const rate = expRateSince(
      this.rateSince,
      checkedExp(state),
      this.now(),
      expRateGraceMs(this.walk)
    )?.perHour;
    return rate !== undefined && rate < floor ? rate : null;
  }

  /**
   * Turns a bounce loop round.
   *
   * Only a bounce loop has a direction: a plain loop runs its list one way
   * and `nextStop` ignores `forward` for it, so reversing one would be a
   * control that does nothing. Takes effect at the next step, so a leg in
   * flight finishes where it was going.
   */
  reverse(): string | null {
    if (!this.loop || (this.status !== 'running' && this.status !== 'stopped')) {
      return t('automation.loops.refusalNotLooping');
    }
    if (!this.loop.bounce) return t('automation.loops.refusalNotBounce');
    this.forward = !this.forward;
    this.events.notice?.(t('automation.loops.reversed'));
    this.publish();
    return null;
  }

  /** The session is gone: a dwell or a wait still on the clock plans nothing after it. */
  dispose(): void {
    this.clearTimer();
    this.fight.forget();
    this.knock.forget();
  }

  reset(): void {
    this.clearTimer();
    this.fight.forget();
    this.knock.forget();
    this.loop = null;
    this.stopRooms = [];
    this.loadOptions(null);
    this.offTheLoopIn = null;
    this.legs.reset();
    this.status = 'idle';
    this.reason = null;
    this.heldForParty = false;
    this.index = 0;
    this.laps = 0;
    this.cameRound = false;
    this.failures = 0;
    this.clearedAt.clear();
    this.sawMonster = false;
    this.clocks.reset();
    this.refillLaps.reset();
    this.waiting = false;
    this.lingering = false;
    this.stay.forget();
    this.hurt = false;
    this.drained = false;
    this.afflicted = null;
    this.heldSince = null;
    this.escaped = false;
    this.errand = false;
    this.offline = false;
    this.stoppedIn = null;
    this.startedAt = null;
    this.lapBegunAt = null;
    this.runsIn = false;
    this.expAtStart = null;
    this.rateSince = null;
    this.expected = null;
    this.publish();
  }

  /**
   * Whether this loop is to be carried into the next connection.
   *
   * True only for a loop the connection went out from under — running, or
   * stopped with its place kept, since a stop is a pause and the lap is still
   * there to press play on. `SessionManager.connect` resets everything else a
   * session holds and reads this to leave the loop alone; a loop nothing has
   * started, or one running on a socket that has not closed yet, is put down
   * as before.
   *
   * **A different realm is not a reconnection** and does not consult this:
   * the stops are room ids in a world this character is no longer in, so
   * `SessionManager` drops the lap outright and says so.
   */
  get carried(): boolean {
    return this.offline;
  }

  /**
   * The connection went, lost or closed by this client: Disconnect and quit
   * are not Stop (todo 01).
   *
   * The lap is held, not ended, for `noteEscaped`'s reason: a loop runs until
   * the player stops it, the character dies, or its stops fail wholesale, and
   * a link closing is none of those. The character is still standing
   * wherever the socket went — on this server family a disconnect is not a
   * pause, and whatever was in the room is still there — so the lap picks up
   * from there when the character is back (`noteOnline`).
   *
   * Called **before** the walker is stopped, so the leg ending is read as the
   * socket rather than as a failed stop; and the timer is put down here
   * because every path it could wake — the dwell lapsing, a locate retry —
   * would plan a leg into a closed socket. The dwell itself stays armed
   * (`lingering` and a lapsed `lingerUntil`), so a loss at a stop the lap had
   * reached goes on to the *next* stop afterwards, exactly as the other holds
   * do. The errand is over by construction — `Supplies` starts afresh from
   * the next pack listing — so its hold goes with the socket rather than
   * outliving it.
   */
  noteOffline(): void {
    if (this.offline) return;
    if (this.status !== 'running' && this.status !== 'stopped') return;
    this.offline = true;
    this.clearTimer();
    this.fight.forget();
    // The walker's stop that follows is the offline hold's to book, not the knock's.
    this.knock.interrupted();
    this.errand = false;
    /*
     * The beat after an escape ends with the socket too. Its clock is a
     * pre-outage timestamp, so it would let go on the first line back anyway
     * — announcing *recovered from the retreat* for a retreat that ended when
     * the link did — and the two facts it was really waiting for are read
     * afresh from that line: the health by the `hurt` hold, and the room by
     * `SessionManager`, which forgets what was run from on every connection.
     */
    this.escaped = false;
    // The wait goes with the session (`PartyWait.forget`); the next one stops the lap again.
    const forParty = this.heldForParty;
    if (forParty) {
      this.status = 'running';
      this.reason = null;
      this.heldForParty = false;
      this.stoppedIn = null;
    }
    if (this.status !== 'running') return;
    this.waiting = true;
    this.events.notice?.(
      forParty ? t('automation.loops.heldOfflineForParty') : t('automation.loops.heldOffline')
    );
    this.publish();
  }

  /**
   * The character is back in the realm and the client knows where it is.
   *
   * Lets the hold go and leaves the deciding to the next `onCharacter`, which
   * `noteErrandOver` already does: it re-reads the fight, the health and the
   * dwell from the state actually on the books before planning anything, and a
   * second copy of that here would be the two halves of one gate. The locate
   * budget starts over because the fact it bounds — where the character is —
   * has just been re-established. A stopped loop stays stopped; `resume` plans
   * afresh from wherever the character is, as it always has.
   */
  noteOnline(): void {
    if (!this.offline) return;
    this.offline = false;
    if (this.status !== 'running') return;
    this.locates = 0;
    this.sheetWait.reset();
    this.holdUnsaid.add('health').add('mana');
    // An hour offline is not an hour at no experience: the rate starts over
    // from the first state that arrives back in the realm.
    this.reanchor = true;
    /*
     * A dwell the loss interrupted gets its timer back for whatever is left
     * of it. `noteOffline` put the timer down, and `onCharacter` only ends a
     * lapsed dwell when a line arrives — an empty lair at night changes
     * nothing for minutes, which is the reason the dwell owns a timer at all.
     */
    if (this.lingering) this.armDwell(Math.max(0, this.lingerUntil - this.now()));
    /*
     * Another walk has the character — the route the player was walking,
     * handed back to the walker a moment before this — so the lap stays
     * exactly where it was before the loss: dormant under that route, woken
     * by `onWalkEnded` when it ends. `Walker.start` supersedes a walk silently,
     * so waking the lap here would have it plan a leg over the route the
     * console has just said it picked back up. The `retreated` hold waits out
     * a walk home for the same reason.
     */
    if (this.planner.walking()) {
      // Asleep, not waiting: `noteOffline` armed `waiting` for the ordinary
      // case, and left set it would plan on the very next line.
      this.waiting = false;
      this.publish();
      return;
    }
    this.waiting = true;
    // Said only when the lap will in fact walk on. Under the health floor it
    // goes on holding, and `mended` says so on the line it does.
    if (!this.hurt) this.events.notice?.(t('automation.loops.walkingOnAfterReconnect'));
    this.publish();
  }

  /** The lap and its place, for the character's record; null with no lap. See `CarriedLap`. */
  get place(): CarriedLap | null {
    if (this.loop === null || (this.status !== 'running' && this.status !== 'stopped')) return null;
    return {
      loop: this.loop,
      index: this.index,
      forward: this.forward,
      laps: this.laps,
      ...(this.leftFrom === null ? {} : { leftFrom: this.leftFrom }),
      running: this.status === 'running' || this.heldForParty,
      reason: this.heldForParty ? null : this.reason,
      startedAt: this.startedAt,
      lapBegunAt: this.lapBegunAt,
      ...(this.runsIn ? { runsIn: true } : {}),
      expAtStart: this.expAtStart
    };
  }

  /**
   * A lap the app was running when it last closed, taken up as one a lost
   * connection left: held `offline` until `noteOnline`, which plans the leg to
   * the stop it was heading for from wherever the character is placed. Only
   * into an idle runner; a lap this launch already holds outranks the record.
   */
  carry(lap: CarriedLap): void {
    if (this.status !== 'idle') return;
    this.loop = lap.loop;
    this.stopRooms = this.roomsOf(lap.loop);
    // A relaunch takes the lap up without a start, and the clocks live only in
    // memory: unread, every boss would count as due at once.
    this.seedClocks(lap.loop, this.run);
    this.loadOptions(lap.loop);
    this.offTheLoopIn = null;
    this.legs.reset();
    this.index = lap.index;
    this.forward = lap.forward;
    this.laps = lap.laps;
    this.leftFrom = lap.leftFrom ?? null;
    this.status = lap.running ? 'running' : 'stopped';
    this.reason = lap.reason;
    this.startedAt = lap.startedAt;
    this.lapBegunAt = lap.lapBegunAt;
    this.runsIn = lap.runsIn === true;
    this.expAtStart = lap.expAtStart;
    this.offline = true;
    this.waiting = lap.running;
    if (lap.running) {
      this.events.notice?.(t('automation.loops.carriedOver', { loopName: lap.loop.name }));
    }
    this.publish();
  }

  /**
   * The pack ran short and the character is going shopping. The lap is held,
   * not ended, for `noteEscaped`'s reason: an errand is automation working.
   *
   * The leg being walked is the caller's to end — `Supplies` starts its own
   * walk through the same walker, which supersedes the leg — and what ends
   * here is booked as neither an arrival nor a failure. When the errand is
   * over the lap plans its next leg from the shop, exactly as it does from
   * wherever a fight left it.
   */
  noteErrand(): void {
    if (this.status !== 'running' || this.errand) return;
    this.errand = true;
    // The errand's walk supersedes the leg, and `Walker.start` says no `ended` for it.
    this.leg = null;
    this.knock.interrupted();
    this.waiting = true;
    this.events.notice?.(t('automation.loops.heldForErrand'));
    this.publish();
  }

  /** The errand is over, however it ended; the next status line walks on. */
  noteErrandOver(): void {
    if (!this.errand) return;
    this.errand = false;
    if (this.status !== 'running') return;
    this.waiting = true;
    this.events.notice?.(t('automation.loops.walkingOnAfterErrand'));
    this.publish();
  }

  /**
   * The character ran away. The lap is held, not ended.
   *
   * A loop runs until the player stops it, the character dies, or it gives up
   * on its own stops — running away is none of those, and a lap that ended at
   * the first escape is a lap that ends the first time automation works.
   *
   * But it is not walked on from either. An escape leaves the character one room
   * from what it ran from and the next leg is planned from where it landed:
   * measured (`logs/2026-09-02_09-58-25_festus.mudcap.jsonl`) a `reverse-step`
   * escape sent `e` and the loop sent `w` two seconds after `*Combat Off*`,
   * straight back to the cave worm, three round trips, 51 HP to 15, ended by
   * the player typing a direction by hand. So the lap stands still until the
   * fight is over, the health is back (`restTo`, the hold `health`
   * already uses) and `tuning.loop.escapeSettleMs` has passed — the floor under
   * it, for an escape at full health where no threshold has anything to say.
   *
   * **And standing still is what lets the character mend**: `mayRest` refuses
   * while a loop is marching and allows it while one is held, so those two
   * seconds used to be the whole window the character had to sit down in.
   */
  noteEscaped(until = 0, runBelowMana = 0, toLimits = false): void {
    if (this.status !== 'running') return;
    if (this.escaped) return this.notePvpWindow(until);
    this.escaped = true;
    this.escapedAt = this.now();
    // A Rest Up Here hold outranks the run's, and its next statline says what is short.
    const why = until > this.escapedAt ? 'player' : 'settle';
    this.waitsFor = this.restingUp ? null : { why };
    this.knock.interrupted();
    this.escapedUntil = until;
    this.escapeManaFloor = runBelowMana;
    this.escapeToLimits = toLimits;
    this.manaWaitSaid = false;
    this.waiting = true;
    /*
     * The dwell is left exactly as it was, which is what `hurt` does too: a
     * escape out of a stop the lap had already reached still counts as having
     * reached it, so when the hold lets go the lap goes on to the *next*
     * stop rather than walking back into the one it just ran out of.
     */
    this.events.notice?.(
      until > this.escapedAt
        ? t('automation.loops.heldAfterPvp', {
            minutes: Math.ceil((until - this.escapedAt) / 60_000)
          })
        : t('automation.loops.heldAfterEscape')
    );
    this.publish();
  }

  /**
   * A player's blow while the lap is held after a run: the hold lasts until
   * its window ends, though no second run went (cooldown, or nothing taking
   * the character anywhere). Nothing while no run holds the lap (todo 78).
   */
  notePvpWindow(until: number): void {
    if (this.escaped) this.escapedUntil = Math.max(this.escapedUntil, until);
  }

  /**
   * The player moved the character themselves; a loop yields exactly as a walk
   * does — and for the same narrowed reason. See `Walker.notePlayerMoved`:
   * typing is not taking the wheel, and a lap that ended because somebody
   * checked their experience was a lap ended by nothing.
   */
  notePlayerMoved(): void {
    this.stop(t('automation.walk.reasonPlayerTookOver'));
  }

  /**
   * The walk this loop was running has ended. `ok` is true when it arrived.
   *
   * Called by whoever owns the walker, because the walker itself knows nothing
   * about loops — which is what keeps a plain walk a plain walk.
   */
  onWalkEnded(ok: boolean, why: string | null, state: CharacterState): void {
    this.leg = null;
    if (this.status !== 'running' || !this.loop) return;
    /*
     * Held after an escape, so this walk is not the loop's: `Walker` stopped the
     * loop's leg when the fight started, and what ends here is either that
     * stopped leg or the `safe-haven` retreat, which walks the character
     * somewhere the lap never chose. Neither is an arrival at a stop and
     * neither is the stop failing — the lap picks up where it left off when
     * the hold lets go.
     */
    if (this.escaped || this.errand || this.offline) {
      this.knock.interrupted();
      this.waiting = true;
      return;
    }
    if (this.knock.walking) {
      this.knocked(ok, why, state);
      return;
    }
    if (ok) {
      this.failures = 0;
      if (this.stoppingBefore) this.stopShortOf(this.index);
      else this.arrive(state);
      return;
    }
    // A leg the hold for health or mana ended (`holdForVital`): the lap waits where it stands.
    if (
      (this.hurt && why === legHeldFor('health')) ||
      (this.drained && why === legHeldFor('mana'))
    ) {
      this.waiting = true;
      return;
    }
    /*
     * Combat is the one failure that is not one. `Walker` stops the moment a
     * fight starts; the loop waits for it to finish and plans again from
     * wherever the character ended up, which is what a person does.
     *
     * **Compared against the copy itself, never against a word in it**
     * (2026-09-02). This read `/combat/i`, and the walker's reason was
     * reworded to `a fight started` — which is the right wording, because the
     * old one was a present-tense claim that went false the moment
     * `*Combat Off*` arrived — and the substring stopped matching. Nothing
     * broke, because `state.inCombat` is still true on the state that stopped
     * the walk and carries the branch on its own; that is exactly how a half
     * of a pair rots unnoticed. `LOST` above is matched by key for the same
     * reason.
     */
    if (this.fightHeld(state) || why === t('automation.walk.reasonCombat')) {
      this.waiting = true;
      return;
    }
    /*
     * The walk died of a lost location, not of the route: the same missing
     * fact the planner's lost path recovers with one `rm`. Not counted as a
     * failure — the stop was never reached to fail at — and not skipped,
     * because the stop is fine; the character is what needs finding.
     */
    if (
      why !== null &&
      LOST.some((key) => isSaidBy(key, why)) &&
      this.locates < tuning().loop.maxLocates
    ) {
      /*
       * Unless the realm has already said where (todo 767): the step's stale
       * probe is a `rm`, and its `Location:` placed the character before the
       * walk's deadline ended it *nothing came back*. Asked on the sentence,
       * a second `rm` repeated the coordinates; planned from them instead.
       */
      if (state.room.resolvedBy === 'coordinates') {
        this.advance(false);
        return;
      }
      this.retryAfterLocate();
      return;
    }
    this.fail(why ?? t('automation.loops.fallbackWhy'));
  }

  /** Character state changed: the moment a fight ends, or a linger lapses. */
  onCharacter(state: CharacterState): void {
    if (this.status !== 'running' || !this.loop) return;
    this.legs.seen(state.room.arrival);
    this.passing.say(state, this.passingBy(state), this.events.notice);
    /*
     * Before the phase check, not after: a lost socket leaves the phase
     * `unknown` and the next connection walks it through the login screens,
     * and every one of those would otherwise read as the character leaving.
     * Nothing is decided until `noteOnline` says the character is back.
     */
    if (this.offline) return;
    if (state.phase !== 'in-game') {
      this.stop(t('automation.loops.reasonLeftRealm'));
      return;
    }
    this.anchorPending(state);
    // Before the fight hold: a monster met in the first room of the loop is the lap's.
    if (this.beginIfOnLoop(state)) this.publish();
    /*
     * What the stop under the character's feet holds, for the clock it may
     * state (todo 15). **Only while dwelling**: during a leg the room is a
     * corridor, and a wandering monster met in one would otherwise be read as
     * the next stop's lair — a false clear, and a lair sat out for a full
     * clock on the strength of it.
     */
    // Next door on a knock, what is there is not the stop's.
    if (this.lingering && !this.knock.away(this.planner.hereNow())) {
      const monsters = monstersHere(state);
      if (monsters) this.sawMonster = true;
      this.roomClear = !monsters;
      // The room waited in was filled and is cleared: nothing more to stand here for.
      if (this.stay.cleared(this.sawMonster, this.roomClear)) this.lingerUntil = this.now();
      this.readStand(state);
    }
    const here = this.lingering ? null : this.planner.hereNow();
    const at = here === null ? -1 : this.stopRooms.indexOf(here);
    // A room lost for a line on a leg is not a room walked out of.
    const lost = !this.lingering && here === null;
    const leg = lost
      ? null
      : this.clocks.onLine(this.loop, at, monstersHere(state), this.clearedAt, this.now());
    if (leg)
      this.events.notice?.(t('automation.loops.refillLeg', { stop: leg.room }), 'loop-refill-leg');
    /*
     * The walker's own definition (`fightIsRunning`), and after it the signs
     * `LoopFight` holds on. Read off the server's flag alone, a kill beside a
     * second monster planned a leg the walker refused, on every status line
     * the survivor went on biting (2026-09-04).
     */
    if (this.fightHeld(state) && !this.leavesFight()) {
      // Fighting is the point; nothing to decide until it is over.
      this.waiting = true;
      return;
    }
    // A stay left for a clock is said by `step`; this is for a fight nothing will fight.
    if (!this.leavesFight()) this.fight.noteWalkingOut(state, () => this.runsThrough(state));
    /*
     * A lap that has stopped working looks exactly like one that is working
     * for as long as nobody is watching. Judged after the fight, so a kill in
     * progress is finished, and before the holds, because a lap resting for
     * an hour under `restBelow` at no experience is the case this exists for.
     */
    const rate = this.rateUnderFloor(state);
    if (rate !== null) {
      const reason = t('automation.loops.reasonLowExp', {
        rate: Math.round(rate),
        floor: this.walk.minExpPerHour
      });
      // The stop was already loud; naming the better lair makes it useful (todo 05).
      const better = this.events.betterSpot?.() ?? null;
      this.stop(better === null ? reason : `${reason} ${better}`, 'loop-rate-floor');
      return;
    }
    /*
     * A condition the server has stated holds the lap between legs — MegaMUD's
     * `IgnoreBlind` / `IgnorePoison` / `IgnoreConfusion` defaults. Before the
     * health hold, because a poisoned character under `restBelow` is resting
     * *and* waiting, and the chip should say the thing that will still be
     * true when the health is back. The edge is published and said once each
     * way.
     */
    const affliction = afflictionHolding(state.afflictions, this.movement);
    /* The bound, and why the lap takes one of its own — see `heldSince`. */
    const spent =
      this.heldSince !== null && this.now() - this.heldSince >= tuning().walk.heldFallbackMs;
    if (affliction !== null && !spent) {
      this.heldSince ??= this.now();
      if (this.afflicted !== affliction) {
        if (this.afflicted === null) this.events.notice?.(t('automation.loops.afflicted'));
        this.afflicted = affliction;
        this.waiting = true;
        this.publish();
      }
      return;
    }
    this.heldSince = null;
    if (this.afflicted !== null) {
      this.afflicted = null;
      // Silent when the window is what released it: the condition has not
      // passed, and the leg about to be planned is how the lap finds out.
      if (!spent) this.events.notice?.(t('automation.loops.afflictionOver'));
      this.publish();
    }
    const fraction =
      state.vitals.hp !== null && state.vitals.hpMax ? state.vitals.hp / state.vitals.hpMax : null;
    if (this.holdForVitals(state)) return;
    if (this.restingUp) {
      const short = shortOf(state, restUpTo(this.health));
      if (short !== null) return this.waitFor(short);
      this.restingUp = false;
      this.events.notice?.(t('automation.loops.restedHere'), 'loop-vitals-hold');
      this.publish();
    }
    if (this.escaped) {
      /*
       * Every one of these is *the reason for running away is over*: a
       * player's PvP window, the health the `health` hold would have asked for
       * anyway, the mana the run was for, the settle, and no other walk
       * running. The settle is asked after the pools so that a pool that is
       * short is what `need` reports. A `safe-haven` retreat is walking
       * this character home, and handing the walker a second route would
       * abandon that one silently. An unknown health fraction lets go, the
       * rule every threshold here follows: unknown is not low, and a lap that
       * waited for a number nobody sent would never walk again.
       *
       * A player's attack is over when the server stops counting it, not
       * when the room is quiet: the lap walking on inside the window is the
       * lap walking back towards the attacker, who can still swing and
       * whose blow still makes a hang-up unclean (`PVP_WINDOW_MS`).
       */
      if (this.now() < this.escapedUntil) return this.waitFor({ why: 'player' });
      const hurt: LoopNeed | null =
        fraction !== null && fraction < this.resumeAt()
          ? { why: 'health', to: this.resumeAt() }
          : null;
      const short = hurt ?? this.manaShortAfterRun(state);
      // Run into a room that takes health: neither comes back there (`holdForVital`).
      if (short !== null && this.hurtsHere(state) === null) return this.waitFor(short);
      if (this.now() - this.escapedAt < tuning().loop.escapeSettleMs) {
        return this.waitFor({ why: 'settle' });
      }
      if (this.planner.walking()) return;
      this.escaped = false;
      this.events.notice?.(t('automation.loops.walkingOnAfterEscape'));
      this.publish();
    }
    // Nothing is decided while the errand has the character; `noteErrandOver`
    // sets `waiting` so the line after it plans the next leg.
    if (this.errand) return;
    if (this.lingerUntil > this.now()) return;
    if (this.sheetWait.holds(this.now())) return;
    if (this.lingering) {
      // A knock's walk under way ends first; its end walks on (`knocked`).
      if (this.knock.walking) return;
      // The stay is up: on to the next stop, not back to this one.
      this.lingering = false;
      this.waiting = false;
      this.step();
      return;
    }
    /*
     * The answer to a locate is the character placed. Any other line is not
     * it: re-planned on each, the same unplaced room asked again, and eight
     * status lines in one read put five `rm`s on the wire before the first
     * was answered (todo 759).
     */
    if (this.asked) {
      if (this.planner.hereNow() === null) return;
      this.clearTimer();
    }
    if (!this.waiting) return;
    this.waiting = false;
    /*
     * A hold taken mid-leg (health, mana, a condition) holds between legs, so
     * the leg under way walks on and its `onWalkEnded` is the next plan. A
     * leg planned here as the hold lets go is a second one over it: Rayzor,
     * OCI 2026-12-09, `Fixed; the loop continues.` on the line a step landed,
     * then `e` twice and `sw` twice, each spare move's `There is no exit`
     * charged to a real exit, and the lap's detour through the Dirt Path
     * lairs that killed Brakkle.
     */
    if (this.planner.walking()) return;
    this.advance(false);
  }

  /** Walk to the current stop, or move on to the next when already there. */
  private advance(first: boolean): string | null {
    const loop = this.loop;
    if (!loop) return 'No loop.';
    const stop = loop.stops[this.index];
    if (!stop) return this.fail(t('automation.loops.reasonStopMissing'));

    /*
     * The errand has the character, so this loop plans nothing — the same hold
     * `onCharacter` states, made here because this is the funnel every caller
     * reaches and that one was not. The dwell timer walked straight past it:
     * measured (`logs/2026-09-03_22-46-50_festus.mudcap.jsonl`), a lap dwelling
     * at a stop when `Supplies` took the character shopping had its dwell lapse
     * mid-errand, `step` consumed a stop the lap never visited, and `advance`
     * then planned across the *errand's* moves — five `rm`s, exactly
     * `maxLocates`, one every two `locateWaitMs` for the length of a 31-step
     * walk, into a realm where an unknown command is said out loud in the room.
     * `waiting` is what `noteErrandOver` hands back to `onCharacter`.
     */
    if (this.standingAside()) {
      this.waiting = true;
      return null;
    }

    /*
     * A fight in progress is waited out before anything is planned. `start`
     * and `resume` both reach here directly, and each used to plan
     * mid-fight — the room a leg is planned from is the room the fight is
     * *in*, so its first step walked out of it. Fighting is the point of a
     * loop; clearing the room comes first, and `onCharacter` advances the
     * moment the fight ends. Not a failure: nothing about the stop is wrong.
     */
    if (this.fighting && !this.leavesFight()) {
      // A lap started or played into a fight wants auto-combat first, as it
      // would on reaching the loop: off, nobody hits back and the fight it
      // waits for never ends (2026-10-08, Soul shot at for 49 minutes).
      if (this.lapBegunAt === null) this.events.wantsCombat?.();
      this.waiting = true;
      return null;
    }

    /*
     * Nor while the lap is held for health or mana. Start and play reach here
     * without a status line between, so `onCharacter`'s hold alone let the
     * first leg go (2026-10-09: festus pressed Loop resting at 165/320 under
     * `restBelow` 0.85, and `e` went 3ms after the lap started).
     */
    if (this.hurt || this.drained) {
      this.waiting = true;
      return null;
    }

    /*
     * Nothing is planned across an unanswered move. `*Combat Off*` arrives
     * before the room the last step reached, so this is the ordinary case at
     * the exact moment a loop wants to plan — and a leg planned from the room
     * being left starts with the direction already on the wire. Not a failure
     * either: the fact is arriving, so it is waited for rather than counted
     * against the stop.
     */
    if (this.planner.moveInFlight()) return this.waitToBePlaced();

    /*
     * Nor into a rest this client asked for a millisecond ago.
     *
     * The lap is *running* in the tick a fight ends, and it has a hold — a
     * fight holds the lap, and a held lap is exactly when resting is right, so
     * `mayRest` passes honestly. Then the hold lifts and the lap advances into
     * the rest it just authorised. Not a failure and not a lost character: the
     * answer is arriving and it is waited for, which is `moveInFlight`'s own
     * treatment one line up.
     */
    if (this.planner.restInFlight()) return this.waitForRest();

    /*
     * Nor past a supply the inventory is short of. `Supplies` reads the status
     * line after the lap does, so a leg planned first always had the character
     * walking by then, and a loop that never paused never shopped (2026-12-31,
     * Yang set to keep 2 brass lamps and holding none).
     */
    if (this.events.shopsFirst?.() === true) {
      this.waiting = true;
      return null;
    }

    const target = splitStop(stop);
    if (this.planner.here(target)) {
      // Standing on the loop already, whichever branch is taken: `first` moves
      // to the next stop rather than dwelling on the one under its feet, and
      // that is still a lap that has begun.
      if (!first) this.arrive();
      else {
        this.beginLap();
        // Begun standing on the stop, the lap has arrived there: a leg out of a boss runs.
        this.leftFrom = this.index;
        this.step();
      }
      return null;
    }
    const kind = this.kindInto(this.stopRooms, this.index, loop.bounce === true);
    const planned = this.planner.routeTo(target, kind, this.options.avoided);
    // Long to plan, so off this thread: the lap waits a beat and asks again.
    if (stillPlanning(planned)) return this.waitThenAdvance(tuning().walk.holdMs);
    /*
     * Stop Before Entering Room: the leg ends in the room before (`stopShort`,
     * past a random landing too) and the lap stops there until Resume, which
     * walks the last step in (`passedBefore`).
     */
    const short = stop.stopBefore === true && this.passedBefore !== this.index;
    const route =
      short && typeof planned !== 'string' && !planned.blocked ? stoppedBefore(planned) : planned;
    if (route !== planned && typeof route !== 'string' && route.steps.length === 0) {
      this.stopShortOf(this.index);
      return null;
    }
    this.stoppingBefore = short;
    if (typeof route !== 'string' && route.avoidedThrough !== undefined) {
      const rooms = route.avoidedThrough.map((room) => room.name).join(', ');
      this.events.notice?.(t('automation.loops.avoidedThrough', { rooms }), 'loop-avoid');
    }
    if (typeof route === 'string') {
      /*
       * Lost, not blocked: the plan failed for want of a location, which is a
       * fact one `rm` away. Ask, wait for the answer to resolve the room, and
       * try the same stop again — measured live, this exact recovery is what
       * kept the overnight driver grinding, and it belongs in the client.
       *
       * **Not a refusal**, so none is returned (todo 762): the lap is running
       * and asking, and `start` handing this string back had the press report
       * *I cannot tell which room you are in* over a lap that went on
       * retrying. The budget running out is `fail`'s, which is said.
       */
      if (route === t('session.loop.unknownRoom') && this.locates < tuning().loop.maxLocates) {
        this.retryAfterLocate();
        return null;
      }
      return this.fail(route);
    }
    /*
     * Blocked only by what has not been read yet (the sheet asked on entry,
     * the purse, the statline's health): planned again once the answer has had time
     * to land, rather than skipped. Soul's lap back from a reconnect skipped
     * the assassin's throne room over a locked door planned 3 s before his
     * `st` answered (2026-12-20). The budget spent, it is refused as before.
     */
    const { sheetWaitMs, sheetWaits } = tuning().loop;
    const unread = this.sheetWait.take(route, this.now(), sheetWaitMs, sheetWaits);
    if (unread !== null) {
      if (unread.first) {
        const why = (route.blocks ?? []).map(describeBlock).join('; ');
        this.events.notice?.(t('automation.loops.waitingForSheet', { stop: target.name, why }));
      }
      return this.waitThenAdvance(sheetWaitMs);
    }
    const needs = this.legNeeds(loop, stop, route);
    if (needs.kind === 'held') return null;
    if (route.blocked) {
      this.events.legRefused?.(refusedLegOf(this.planner.hereNow(), stop.room, kind, route));
    }
    if (needs.kind === 'refused') return this.fail(needs.why);
    // A run to the loop leaves every fight but this one: the way on works only once it is won.
    const next = route.steps[0];
    if (this.runsIn && this.fighting && next !== undefined && wantsEmptyRoom(next)) {
      this.clearingIn = next.from;
      this.events.wantsCombat?.();
      this.waiting = true;
      return null;
    }
    const refused = this.planner.walk(
      route,
      kind,
      this.events.willFight?.() === false || this.leavesFight(),
      this.runsIn
    );
    if (refused !== null) {
      /*
       * The walker refusing over combat is the fighting guard above losing a
       * race with the wire, not a stop that cannot be reached — the same
       * distinction `onWalkEnded` draws with the same test. Waited out rather
       * than counted: skipping a lair because a fight was running in it would
       * give up on the stop for doing exactly what the loop came for.
       */
      if (refused === t('automation.walk.refusalInCombat')) {
        this.fighting = true;
        this.waiting = true;
        this.publish();
        return null;
      }
      return this.fail(refused);
    }
    this.locates = 0;
    this.sheetWait.reset();
    this.leg = { to: this.stopRooms[this.index] ?? null, runs: this.runsLeg(loop, stop) };
    this.events.legPlanned?.(this.planner.hereNow());
    return null;
  }

  /**
   * A beat, for a `rest` whose answer has not come back (todo 14).
   *
   * Not `waitToBePlaced` below: that one is for a character the client has
   * *lost* and spends `maxLocates` asking the realm where it is standing.
   * Nothing is lost here — a rest is in flight and the window is about to
   * close on its own, either because `(Resting)` arrived or because
   * `tuning.rest.askedMs` expired — so the lap waits a beat and asks again.
   *
   * The hold it reports is derived in `progress`, never latched here: the wait
   * ends six ways and five of them call `clearTimer`.
   */
  private waitForRest(): null {
    return this.waitThenAdvance(tuning().walk.holdMs);
  }

  /** Waits `ms`, then plans the same stop again unless something else has moved the lap on. */
  private waitThenAdvance(ms: number): null {
    this.waiting = true;
    this.publish();
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.status !== 'running' || this.fighting || this.offline || !this.waiting) return;
      this.waiting = false;
      this.advance(false);
    }, ms);
    this.timer.unref?.();
    return null;
  }

  /**
   * Holds until the move on the wire has landed, then plans from where it
   * left the character.
   *
   * The retry is ordinarily the arriving room itself: it changes character
   * state, `onCharacter` sees the loop still waiting, and the leg is planned
   * with the room correct. The timer is only the backstop for a move the
   * server swallowed, and **it asks nothing** (todo 764): the move's own claim
   * does, `Claims`' stale probe at `parse.staleProbeMs`, and is written off
   * on its own clock. This asked too, on its own key, and coalescing stops at
   * the socket, so one silence cost two `rm`s. It waits the claim out, and
   * plans once it is settled; a room still unplaced then asks as any lost
   * plan does.
   */
  private waitToBePlaced(): null {
    this.waiting = true;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      // `waiting` false means the room landed and the loop has already moved
      // on; this timer is then a leftover with nothing to say.
      if (this.status !== 'running' || this.fighting || this.offline || !this.waiting) return;
      if (this.planner.moveInFlight()) {
        this.waitToBePlaced();
        return;
      }
      this.waiting = false;
      this.advance(false);
    }, tuning().loop.locateWaitMs);
    this.timer.unref?.();
    return null;
  }

  /**
   * Ask where the character is and try the same stop again once the answer
   * has had time to land. One place, because the walk-ended path and the
   * plan-failed path recover from the same missing fact the same way.
   */
  private retryAfterLocate(): void {
    /*
     * Never across an errand. `moveInFlight` answers *the wire*, not *this
     * loop*, so while `Supplies` walks the character to a shop it is true on
     * every step of a route the loop did not send — and reading that as a move
     * the server swallowed spends the whole `maxLocates` budget asking where a
     * character that was never lost is standing.
     */
    if (this.standingAside()) {
      this.waiting = true;
      return;
    }
    this.locates += 1;
    this.events.locate?.();
    this.waiting = true;
    this.clearTimer();
    this.asked = true;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.asked = false;
      if (this.status !== 'running' || this.fighting || this.offline) return;
      this.waiting = false;
      this.advance(false);
    }, tuning().loop.locateWaitMs);
    this.timer.unref?.();
  }

  /**
   * This run has reached the loop. Once per press of Start or play, and not
   * again for a lap `carry` brings back that had already reached it: a
   * relaunch is not the player starting it.
   *
   * Reached at the first room of the loop the character stands in, a leg's
   * included (`beginIfOnLoop`, the user, 2026-12-05: Cretin fought three
   * Firepits monsters on the loop's own legs before the first stop reset the
   * card). `arrive` and `advance`'s `here` branch still begin it on a stop,
   * which is the room `beginIfOnLoop` would find there anyway.
   *
   * Progress is deliberately not published from here: every caller publishes
   * on its own next line, and a second push would be the same fact twice.
   * True when this call began the lap, which also asks for auto-combat
   * (`LoopEvents.wantsCombat`).
   */
  private beginLap(roomName = this.stopName()): boolean {
    if (this.lapBegunAt !== null) return false;
    this.lapBegunAt = this.now();
    this.runsIn = false;
    this.events.lapBegun?.(roomName ?? t('automation.loops.fallbackStop'));
    this.events.wantsCombat?.();
    return true;
  }

  /** Begins the lap when the character stands in a room of the loop. True when it did. */
  private beginIfOnLoop(state: CharacterState): boolean {
    if (this.lapBegunAt !== null) return false;
    const here = this.planner.hereNow();
    // Asked on every status line of the walk out; a room already found off the loop is not asked again.
    if (here === null || here === this.offTheLoopIn) return false;
    if (!this.onTheLoop(here)) {
      this.offTheLoopIn = here;
      return false;
    }
    const stop = this.loop?.stops[this.stopRooms.indexOf(here)];
    const name = state.room.name ?? (stop ? splitStop(stop).name : null);
    return this.beginLap(name ?? t('automation.loops.fallbackRoom'));
  }

  /**
   * Whether `here` is a stop of the lap or a room of a leg between two, each
   * leg planned by distance as the lap walks it (`LoopPlanner.onLeg`): round
   * the list, or both ways along a bounce loop.
   */
  private onTheLoop(here: RoomId): boolean {
    const rooms = this.stopRooms;
    if (rooms.includes(here)) return true;
    const bounce = this.loop?.bounce === true;
    return rooms.some((from, at) => {
      const next = bounce ? at + 1 : (at + 1) % rooms.length;
      const to = rooms[next] ?? null;
      if (from === null || to === null || next === at) return false;
      return this.planner.onLeg(from, to) || (bounce && this.planner.onLeg(to, from));
    });
  }

  /** The name of the stop the lap is on, or null with no loop. */
  private stopName(): string | null {
    const stop = this.loop?.stops[this.index];
    return stop ? splitStop(stop).name : null;
  }

  /**
   * Arrived at a stop: dwell — the configured linger, or long enough to fight.
   * `walked` is the state a walk ended on. A stop the lap already stood in
   * hands none and stands its whole time, or a one-room loop would step to
   * itself without a pause.
   */
  private arrive(walked: CharacterState | null = null): void {
    const loop = this.loop;
    if (!loop) return;
    // A timed stop 0 may be skipped, so the first stop reached after the lap
    // came round stands for it.
    if (!this.beginLap() && this.cameRound) this.events.wantsCombat?.();
    this.cameRound = false;
    const stop = loop.stops[this.index];
    this.leftFrom = this.index;
    // Rest Up Here holds the dwell until rested; Recovery rests to it (`restUpWait`).
    this.restingUp = stop?.rest === 'full';
    if (this.restingUp) this.waitsFor = null;
    if (stop !== undefined) this.events.arrivedAt?.(stop);
    const stayed = this.stay.arrive(
      loop,
      this.index,
      this.stopRooms[this.index] ?? null,
      this.clearedAt,
      this.now()
    );
    const dwell = stayed ?? (stop?.linger ? stop.linger * 1000 : tuning().loop.dwellMs);
    // A boss's stop is knocked on (`beginKnock`), and keeps its time as a stay and a linger do.
    const knocked = loop.arriveAfter !== undefined && stop?.every !== undefined;
    this.emptyStand.begin(walked !== null && stayed === null && !stop?.linger && !knocked);
    this.lingerUntil = this.now() + dwell;
    this.lingering = true;
    this.waiting = true;
    this.beginKnock(loop, stop);
    /*
     * The stop moved, which the card draws. The dwell's *end* is deliberately
     * not published: it was a countdown ("Leaving in 2s") beside a status chip
     * already saying `running`, `fighting` or `resting`, and the two said the
     * same thing — the second of them in the words that explain it. A figure
     * nothing reads is a figure the client does not have, so it stays private
     * to the runner, which is the only thing that acts on it.
     */
    this.publish();
    this.armDwell(dwell);
    if (walked !== null) this.readStand(walked);
  }

  /**
   * A stop whose room read empty ends its stand on the timer, so everything
   * else that reads this state has had it first; a monster showing before the
   * timer gives the stand back what is left of its time (`EmptyStand`). The
   * leg that follows is the record.
   */
  private readStand(state: CharacterState): void {
    const turn = this.emptyStand.read(
      state,
      this.stopRooms[this.index] ?? null,
      this.sawMonster,
      this.planner.moveInFlight()
    );
    if (turn === null) return;
    this.armDwell(turn === 'end' ? 0 : Math.max(0, this.lingerUntil - this.now()));
  }

  /**
   * An owned timer for the dwell, because the stream may say nothing.
   * `onCharacter` also ends a lapsed dwell, but character state is
   * republished only when it changes — and an empty lair at night changes
   * nothing for minutes.
   */
  private armDwell(remaining: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onDwellElapsed();
    }, remaining + 50);
    this.timer.unref?.();
  }

  /**
   * A boss loop standing in a boss's room it waits for: the knock that steps
   * out and back in once the boss's clock is up (`BossKnock`), from the room
   * next door to a room's own monster (`bossOf`, `LoopPlanner.stepOut`).
   */
  private beginKnock(loop: Loop, stop: LoopStop | undefined): void {
    const camp = this.stopRooms[this.index] ?? null;
    if (loop.arriveAfter === undefined || stop?.every === undefined || camp === null) return;
    const out = this.planner.stepOut?.(camp) ?? null;
    // A boss never killed is due now, as `dueStop` counts it.
    this.knock.begin(camp, splitStop(stop).name, out, arrivalDue(stop, this.clearedAt, 0) ?? 0);
  }

  /** Whether the knock waits: the wait is over, the room held a monster, or the lap is held. */
  private knockHeld(): boolean {
    if (this.status !== 'running' || !this.lingering || this.sawMonster || this.fighting)
      return true;
    return this.heldInPlace() || this.planner.walking() || this.planner.moveInFlight();
  }

  /** One walk of the knock, planned and walked as the lap's own leg. */
  private knockWalk(room: RoomId, name: string): KnockWalk {
    const leg = this.planner.routeTo({ name, at: asRoomReference(room) }, 'lap', this.avoided);
    if (stillPlanning(leg)) return { kind: 'planning' };
    const refused = typeof leg === 'string' ? leg : this.planner.walk(leg, 'lap', false, false);
    return refused === null ? { kind: 'walking' } : { kind: 'refused', why: refused };
  }

  /**
   * A knock's walk ended (`BossKnock.ended`): back in with the wait over, on
   * to the next stop. A fight met on the way holds the lap as any fight does.
   */
  private knocked(ok: boolean, why: string | null, state: CharacterState): void {
    if (!ok) this.waiting = true;
    const holding = this.fightHeld(state) || why === t('automation.walk.reasonCombat');
    const left = this.knock.ended(ok, why ?? t('automation.loops.fallbackWhy'), holding);
    if (left === 'in' && this.lingerUntil <= this.now()) this.onDwellElapsed();
  }

  /** Whether something holds the character where it stands, past a dwell's end. */
  private heldInPlace(): boolean {
    return this.hurt || this.drained || this.restingUp || this.escaped || this.standingAside();
  }

  /**
   * Whether the fight around the lap holds it, kept in `fighting`. A hold is a
   * fact the card draws, so its edges are published; the value itself changes
   * once per fight, not once per status line.
   */
  private fightHeld(state: CharacterState): boolean {
    const held = this.fight.holds(state);
    if (this.fighting !== held) {
      this.fighting = held;
      this.publish();
    }
    return held;
  }

  /**
   * The fight's signs ran out with no line to say so (`LoopFight`). On the
   * ground the session hands the lap no lines, so this state is an old one, and
   * in an errand the lap plans nothing: it only lets go of the fight, and the
   * next line decides.
   */
  private onSignsLapsed(state: CharacterState): void {
    if (this.standingAside()) this.fightHeld(state);
    else this.onCharacter(state);
  }

  /**
   * Whether the fight around the lap no longer holds it: a stay's clock has
   * come round, and the character still stands in the stay's room. A fight
   * met once out of that room is the lap's own again. Nor does any fight on a
   * run to the loop, the one it was pressed in included.
   */
  private leavesFight(): boolean {
    return this.runsOutOfFight() || this.stay.leavesFight(this.now(), this.planner.hereNow());
  }

  /** Whether a run to the loop leaves the fight here: every one but in a room it must clear to go on. */
  private runsOutOfFight(): boolean {
    if (!this.runsIn) return false;
    return this.clearingIn === null || this.clearingIn !== this.planner.hereNow();
  }

  /** The dwell timer fired. A fight in progress keeps holding the loop. */
  private onDwellElapsed(): void {
    if (this.status !== 'running' || !this.lingering || this.knock.walking) return;
    // A fight, a hurt hold, the beat after an escape or an errand outlives the
    // dwell: the linger stays armed and `onCharacter` releases it when the
    // fight ends, the health returns, the retreat has settled or the shopping
    // is done. The errand was missing, and it is the one of the four that is
    // *started* by the character standing still — `Supplies.consider` refuses
    // while anything else has it — so a dwell is where it always begins.
    if (this.fighting && !this.leavesFight()) return;
    if (this.heldInPlace()) {
      return;
    }
    this.lingering = false;
    this.waiting = false;
    this.step();
  }

  /**
   * The fraction a lap held for health walks on again at.
   *
   * `restTo` is the ceiling a stretch of resting is carried on to, and it is
   * the same hysteresis the retired `loopResumeAt` stated: a heal that nudges
   * past the floor must not resume a march that dips straight back under it.
   *
   * **A 0 ceiling is not "resume at the floor".** `restTo: 0` means *the single
   * sit-down* to `Recovery`, and it is a value the settings screen offers, the
   * template documents, and `statedTheRestCeiling` has written into every
   * existing file that stated a health block. Reading it as the resume figure
   * would give the lap a zero-width band — it resumes marching at exactly the
   * health it paused at, the next hit puts it back, and that is pause-and-
   * resume at status-line cadence, which is the whole thing this pair exists to
   * prevent. Clamping `loopResumeAt` up to `loopPauseBelow` had the same worst
   * case and nobody ever met it, because the shipped pair was never equal; here
   * equal is the *common* case, so it has to be answered rather than tolerated.
   *
   * So an uncapped rest resumes a margin above the floor. An absolute fraction
   * of maximum rather than a multiplier: a proportional margin vanishes under a
   * low floor, which is the character that most needs the gap. Never above 1 —
   * a floor at 95% must still let the lap go again.
   *
   * The arithmetic itself is `resumeAtHealth` in `src/shared/config.ts`, and
   * moved there when a plain **route** started stopping for the same pair
   * (2026-09-02): two things travel now, and two copies of one rule agree only
   * until one of them is edited.
   */
  private resumeAt(): number {
    return resumeAtHealth(this.health, tuning().loop.resumeMarginWhenUncapped);
  }

  /**
   * The mana a lap still waits for after a run, or null at the line, while
   * mana is under the run's floor: the next fight's first cast would run
   * again. Let go on health alone, Rayzor ran six times in a minute at full
   * health, with `restBelowMana` at 0 resting nothing in between
   * (2026-11-12). Standing here, mana comes back on the tick. Unknown lets go.
   */
  private manaShortAfterRun(state: CharacterState): LoopNeed | null {
    const margin = tuning().loop.resumeMarginWhenUncapped;
    const line = Math.max(
      resumeAfterManaRun(this.escapeManaFloor, this.health, margin),
      this.escapeToLimits ? resumeAfterTeleportMana(this.health, margin) : 0
    );
    const share = manaFraction(state);
    if (line <= 0 || share === null || share >= line) return null;
    if (!this.manaWaitSaid) {
      this.manaWaitSaid = true;
      this.events.notice?.(
        t('automation.loops.heldForManaAfterEscape', {
          percent: percentText(share),
          target: percentText(line)
        })
      );
    }
    return { why: 'mana', to: line };
  }

  /**
   * Whether the lap waits for health or for mana (todo 825): under the floor
   * to stop and back to the line to go on, one rule for both
   * (`stillFor`). Taken only by a running lap; an unknown figure never
   * holds and lets a held lap go.
   */
  private holdForVitals(state: CharacterState): boolean {
    return this.holdForVital('health', state) || this.holdForVital('mana', state);
  }

  /** What takes health in the room stood in, or null: nothing is waited for there. */
  private hurtsHere(state: CharacterState): string | null {
    return this.events.roomHurts?.(state) ?? null;
  }

  /**
   * What the lap is holding for. `Recovery` rests only where nothing in the
   * room attacks first, and after a heal's `*Combat Off*` the room still holds
   * the fight with no flag up (todo 20), so the notice says resting only in a
   * room with nothing else in it.
   */
  private sayHold(vital: LapVital, state: CharacterState): void {
    const beside = monstersHere(state);
    if (vital === 'health') {
      this.events.notice?.(
        beside ? t('automation.loops.tooHurtBeside') : t('automation.loops.tooHurt'),
        'loop-vitals-hold',
        {
          topic: 'loop-health',
          look: 'hold',
          text: beside ? t('pills.loopHurtBeside') : t('pills.loopHurt'),
          end: () => (this.hurt && this.status === 'running' ? 'up' : 'over')
        }
      );
    } else {
      this.events.notice?.(
        beside ? t('automation.loops.tooDrainedBeside') : t('automation.loops.tooDrained'),
        'loop-vitals-hold',
        {
          topic: 'loop-mana',
          look: 'hold',
          text: beside ? t('pills.loopDrainedBeside') : t('pills.loopDrained'),
          end: () => (this.drained && this.status === 'running' ? 'up' : 'over')
        }
      );
    }
  }

  private holdForVital(vital: LapVital, state: CharacterState): boolean {
    const was = vital === 'health' ? this.hurt : this.drained;
    const margin = tuning().loop.resumeMarginWhenUncapped;
    // Never in a room on a timer (`keepsMoving`), and a lap held coming in goes on.
    // Nor in a room the loop never rests in (`rest: never`): the lap walks on to rest elsewhere.
    const restless = this.options.restRefusedAt(this.planner.hereNow());
    // Nor in a fight a run to the loop leaves: it rests once nothing swings, as *Run it* does.
    const leaving = this.runsOutOfFight() && fightIsRunning(state);
    const short =
      !leaving && !keepsMoving(state) && stillFor(vital, state.vitals, this.health, was, margin);
    // Nor in a room that takes health: Cretin's lap waited 52 s in the Silver River, never
    // resting, while the river took 109 hit points (2026-12-24).
    const hurts = short ? this.hurtsHere(state) : null;
    const wanted = short && hurts === null;
    if (hurts !== null && this.status === 'running' && this.saidRestless !== hurts) {
      this.saidRestless = hurts;
      this.events.notice?.(
        t('automation.walk.notRestingHurts', { spell: hurts }),
        'loop-vitals-hold'
      );
    }
    if (
      wanted &&
      restless !== null &&
      this.status === 'running' &&
      this.saidRestless !== restless
    ) {
      this.saidRestless = restless;
      this.events.notice?.(
        t('automation.loops.notRestingHere', { stop: restless }),
        'loop-stop-option'
      );
    }
    const still = wanted && restless === null;
    const held = (was || this.status === 'running') && still;
    const unsaid = this.holdUnsaid.delete(vital);
    if (held === was) {
      if (held && unsaid) this.sayHold(vital, state);
      return held;
    }
    if (vital === 'health') this.hurt = held;
    else this.drained = held;
    if (held) this.waiting = true;
    if (leaving) {
      // Health and mana are let go together, health first: said once, for the last.
      if (vital === 'mana' || !this.drained)
        this.events.notice?.(t('automation.loops.runningOnHurt'), 'loop-vitals-hold');
    } else if (hurts !== null) {
      // Let go because the room hurts, said above: nothing is mended.
    } else if (!held) {
      // Recorded: on screen the hold's pill goes.
      this.events.notice?.(
        vital === 'health' ? t('automation.loops.mended') : t('automation.loops.manaBack'),
        'loop-vitals-back'
      );
    } else this.sayHold(vital, state);
    /*
     * A hold that starts with a leg under way ends the leg here. The walker
     * leaves a lap's vitals to the lap (`lapWalk`), so the leg walked on:
     * Cretin's gear swap after a fight put 169 mana under the floor of 440, the
     * hold was said, and three more steps went into the cockatrices' rooms
     * (OCI, 2026-12-19 02:33:22). `onWalkEnded` waits, and the lap plans again
     * from here once the figure is back. Never a walk the lap handed over: an
     * errand's trip or a run home is not the leg (`onWalkEnded`'s first test).
     */
    if (held && this.leg !== null && !this.errand && !this.escaped && !this.offline) {
      this.planner.standStill(legHeldFor(vital));
    }
    this.publish();
    return held;
  }

  private publish(): void {
    this.events.progress?.(this.progress);
    if (this.supplies !== this.laid) this.layAgain();
  }

  /** A loop with supplies of its own started or stopped: said, then the settings laid again. */
  private layAgain(): void {
    const laying = this.supplies.length > 0;
    const items = (laying ? this.supplies : this.laid)
      .map((row) => `${row.name} ${row.min}-${row.max}`)
      .join(', ');
    this.events.notice?.(
      laying
        ? t('automation.loops.suppliesLaid', { items })
        : t('automation.loops.suppliesLifted', { items })
    );
    this.events.suppliesChanged?.();
  }

  /**
   * On to the next stop. `reached` is false for a stop given up on, which no
   * leg was walked to; `reread` is true once the fight log has answered for it.
   */
  private step(reached = true, reread = false): void {
    const loop = this.loop;
    if (!loop) return;
    this.knock.forget();
    /*
     * A clocked stop reached and being left: its boss's clock from the fight
     * log's kill, read again now. The visit's own reading starts a clock only
     * on a room left empty, and a boss's room keeps its lair: Soul killed the
     * king crab at 04:01 and walked out past giant crabs, no clock started, and
     * the next lap walked back to the Sandbar at 04:18 (2026-12-21).
     */
    if (reached && !reread && loop.stops[this.index]?.every !== undefined) {
      this.seedClocks(loop, this.run);
    }
    // Which stop is due reads the bosses' clocks: wait for the fight log's answer.
    if (this.seeding !== null) {
      const run = this.run;
      void this.seeding.then(() => {
        if (this.run === run && this.loop === loop && this.status === 'running') {
          this.step(reached, true);
        }
      });
      return;
    }
    if (reached) this.legs.leaving(this.index);
    else this.legs.lost();
    this.restingUp = false;
    this.passedBefore = null;
    this.saidRestless = null;
    // Leaving: the clock on the stop being left starts now, if this visit
    // actually cleared it. Before the index moves, because it is about the
    // stop under the character's feet.
    this.noteLeaving();
    // A stay left is left for the stop whose clock ended it, through whatever is fought there.
    const dueNow = this.stay.leave();
    const fromStay = dueNow !== null;
    if (fromStay) {
      this.events.notice?.(
        t('automation.loops.leavingStay', {
          room: this.stopName() ?? t('automation.loops.fallbackRoom'),
          stop: dueNow
        })
      );
    }
    /*
     * Which stop to walk to is `dueStop`'s (todo 15), not `nextStop`'s: a
     * lair on a slower clock than the ring around it is standing on only some
     * of the laps, and walking its detour on the others earns the detour and
     * nothing else. With no clock stated anywhere every stop is due, so this
     * answers exactly what `nextStop` answered and a loop written by hand
     * walks as written.
     *
     * The lap count comes back from the same scan, because a skipped stop
     * must not count as a visit — a loop of three rooms would otherwise
     * report laps it never walked.
     */
    const now = this.now();
    const timing = this.arrival.timing(loop, this.index, this.clearedAt, now, {
      stepsTo: (index) => this.stepsTo(loop, index),
      standsAt: (index) => {
        const stop = loop.stops[index];
        return stop !== undefined && this.planner.here(splitStop(stop));
      }
    });
    const next = dueStop(loop, this.index, this.forward, this.clearedAt, now, fromStay, timing);
    this.sayLeavingEarly(loop, next.index);
    this.index = next.index;
    this.forward = next.forward;
    // A lap is the list run through once, however it is walked.
    if (this.refillLaps.lapped(loop, next.index, next.lapped)) {
      this.laps += 1;
      this.cameRound = true;
    }
    this.publish();
    this.advance(false);
  }

  /** The stop being left: its clock, from what this visit saw (`StopClocks.leaving`). */
  private noteLeaving(): void {
    const stop = this.loop?.stops[this.index];
    const visit = { saw: this.sawMonster, clear: this.roomClear };
    this.sawMonster = false;
    this.roomClear = false;
    if (!this.loop || stop === undefined) return;
    const set = this.clocks.leaving(this.loop, stop, visit, this.clearedAt, this.now());
    if (set?.kind === 'refill') {
      const seconds = tuning().loop.refillRecheckSeconds;
      this.events.notice?.(
        t('automation.loops.refillEmpty', { stop: stop.room, seconds }),
        'loop-refill-empty',
        {
          topic: 'refill',
          look: 'wait',
          text: t('pills.refillEmpty', { stop: splitStop(stop).name, left: PILL_LEFT }),
          end: () => (this.status === 'running' ? 'up' : 'over'),
          lastsMs: seconds * 1000
        }
      );
    } else if (set?.kind === 'boss') {
      this.events.notice?.(
        t('automation.loops.bossUnmet', { stop: splitStop(stop).name, due: clockOf(set.due) }),
        'loop-skip-empty'
      );
    }
  }

  /**
   * Seeds each clocked stop's clock from this character's last kill there,
   * where that is later than the clock held. Asked at a start and at play, and
   * answered later: a lap stopped or started again meanwhile takes nothing.
   */
  private seedClocks(loop: Loop, run: number): void {
    const ask = this.planner.killedAt;
    if (ask === undefined || !loop.stops.some((stop) => stop.every !== undefined)) return;
    const seeding: Promise<void> = ask(this.stopRooms)
      .then(
        (kills) => {
          if (this.run !== run || this.loop !== loop) return;
          for (const [index, at] of kills) {
            const stop = loop.stops[index];
            if (stop?.every === undefined) continue;
            if (at <= (this.clearedAt.get(stop.room) ?? -Infinity)) continue;
            this.clearedAt.set(stop.room, at);
            this.events.notice?.(
              t('automation.loops.clockFromKill', {
                stop: splitStop(stop).name,
                killed: clockOf(at),
                due: clockOf(at + stop.every * 1000)
              })
            );
          }
        },
        (error: unknown) =>
          this.events.notice?.(t('automation.loops.killsUnread', { why: String(error) }))
      )
      .finally(() => {
        // A later seed (a Play after a carried lap) may have replaced this one.
        if (this.seeding === seeding) this.seeding = null;
      });
    this.seeding = seeding;
  }

  /** Steps of the leg from here to stop `index`, as the lap would walk it; null where none is planned. */
  private stepsTo(loop: Loop, index: number): ReturnType<ArrivalPlanner['stepsTo']> {
    const stop = loop.stops[index];
    if (stop === undefined) return null;
    const kind = this.kindInto(this.stopRooms, index, loop.bounce === true);
    const planned = this.planner.routeTo(splitStop(stop), kind, this.options.avoided);
    if (stillPlanning(planned)) return planned.steps;
    return typeof planned === 'string' || planned.blocked ? null : planned.steps.length;
  }

  /** A boss loop leaving for a clocked stop before its clock: said, with when it is due. */
  private sayLeavingEarly(loop: Loop, index: number): void {
    const stop = loop.stops[index];
    if (loop.arriveAfter === undefined || stop?.every === undefined) return;
    const last = this.clearedAt.get(stop.room);
    const due = last === undefined ? null : last + stop.every * 1000;
    this.events.notice?.(
      due === null || due <= this.now()
        ? t('automation.loops.leavingForClock', { stop: splitStop(stop).name })
        : t('automation.loops.leavingForClockEarly', {
            stop: splitStop(stop).name,
            minutes: Math.ceil((due - this.now()) / 60_000)
          })
    );
  }

  /**
   * Something else has the character, so the lap plans and asks nothing: an
   * errand, a lost socket, or the ground, which no line reaches `onCharacter`
   * to hold (todo 760). One reading for the three ways a timer reaches the
   * lap: `advance`, `retryAfterLocate` and the dwell's `onDwellElapsed`.
   */
  private standingAside(): boolean {
    return this.errand || this.offline || this.planner.onTheGround();
  }

  private clearTimer(): void {
    this.asked = false;
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * A stop that could not be reached: said, then the *next* stop tried. The
   * route that failed was planned from where the character stands, and the
   * same plan fails the same way (a stop behind an exit the server refuses ate
   * every restart the driver had). `walk.failedLegs` in a row stop the loop,
   * naming the room it planned from; each stop skipped before is its own line
   * (todo 20261105-1440-01: three refused in one tick, two of them unsaid).
   */
  private fail(why: string): string {
    const stopName = this.loop?.stops[this.index]?.room ?? t('automation.loops.fallbackStop');
    this.failures += 1;
    if (this.failures >= this.walk.failedLegs) {
      const from = this.planner.hereNow();
      this.stop(
        from === null
          ? t('automation.loops.giveUpReason', { stopName, why })
          : t('automation.loops.giveUpFrom', { stopName, from, why }),
        'loop-fail'
      );
      // Heard after the stop is said, then published with what the retry made of it.
      if (this.reason !== null) this.events.gaveUp?.(this.reason);
      this.publish();
      return why;
    }
    this.events.notice?.(t('automation.loops.skippingStop', { stopName, why }), 'loop-fail');
    this.step(false);
    return why;
  }

  /**
   * The stops left in this lap, from the one being walked to, as rooms.
   *
   * A lap is the list run through once, however it is walked — the same
   * sentence `step` counts laps by — so a plain loop's remainder is the tail
   * of the list and a bounce loop's is whichever end it is heading for. It
   * stops at the end of the lap rather than running on round the next one: a
   * stop marked twice on one map would say nothing about which visit is
   * owed, and the lap boundary is the honest place to stop counting.
   *
   * Stops the realm could not place drop out, because a room that is not
   * known is not a room the map can mark.
   */
  private remainingStops(): RoomId[] {
    const loop = this.loop;
    if (!loop || this.status === 'idle' || this.status === 'stopped') return [];
    const ahead =
      loop.bounce && !this.forward
        ? // Walking back down the list: this stop, then the ones before it.
          this.stopRooms.slice(0, this.index + 1).reverse()
        : this.stopRooms.slice(this.index);
    return ahead.filter((room): room is RoomId => room !== null);
  }

  /** Every stop of the lap by its written name, with the room it was placed at, if any. */
  private everyStop(): NamedRoom[] {
    return (this.loop?.stops ?? []).map((entry, index) => {
      const room = this.stopRooms[index] ?? null;
      return { name: splitStop(entry).name, room: room === null ? null : asRoomReference(room) };
    });
  }

  /**
   * The room this lap is at or heading for, or null where the realm could not
   * place it and while nothing has been started.
   *
   * Not `remainingStops`, which is deliberately empty for a lap that is not
   * running: that list is what the map *draws*, and a lap the client is not
   * walking must not be drawn as one it is. This is the same fact asked for a
   * different reason — `SessionManager.startMoving` measures how far the
   * character has wandered from the lap before it walks it back — and the
   * difference between the two questions is exactly why they are two
   * accessors.
   */
  get heading(): RoomId | null {
    if (this.loop === null || this.status === 'idle') return null;
    return this.stopRooms[this.index] ?? null;
  }

  /** The rooms of the running lap's stops; none for a lap not running. */
  get lapStops(): readonly RoomId[] {
    return this.status === 'running' ? this.stopRooms.filter((room) => room !== null) : [];
  }

  /**
   * Where the character stood when this lap stopped, for the one caller that
   * measures how far it has wandered since. Null while it is running, and
   * where the client could not place it. See `stoppedIn`.
   */
  get strayedFrom(): RoomId | null {
    return this.status === 'stopped' ? this.stoppedIn : null;
  }

  /**
   * The stop a lap of `loop` started now begins from: the one the character
   * is standing in, else the first. `start` and the route panel's preview of
   * the way to a loop (`loop:join`) both read it, so the two cannot disagree.
   */
  joining(loop: Loop): { stop: number; standing: boolean } {
    const at = loop.stops.findIndex((stop) => this.planner.here(splitStop(stop)));
    return at === -1 ? { stop: 0, standing: false } : { stop: at, standing: true };
  }

  /**
   * How the leg to stop `to` of `loop` is planned: by distance, as a lap, when
   * the character stands on the loop (a stop beside `to`, or the lap's own leg
   * from one into it); from anywhere else it is the way out to the loop,
   * priced as the player's own walk (2026-10-23). By distance, Festus walked
   * from the Frozen Cavern through the Graveyard and six Blackwood Forest
   * lairs to the Webbed Lair and died; the priced walk takes MegaMUD's
   * eastern road. The way out (`join`) does not go round the monsters
   * waiting at `to`, which the lap fights (2026-12-09). `advance`, the
   * resume's measure and the route panel's preview ask the same question.
   */
  legKind(loop: Loop, to: number): WalkKind {
    return this.kindInto(this.roomsOf(loop), to, loop.bounce === true);
  }

  /** The rooms the loop goes round where it can, which every leg is planned with. */
  get avoided(): ReadonlySet<RoomId> {
    return this.options.avoided;
  }

  /** The kind of the leg the running lap is heading along, or null with no lap. */
  get headingKind(): WalkKind | null {
    if (this.loop === null || this.status === 'idle') return null;
    return this.kindInto(this.stopRooms, this.index, this.loop.bounce === true);
  }

  private kindInto(rooms: ReadonlyArray<RoomId | null>, to: number, bounce: boolean): WalkKind {
    const here = this.planner.hereNow();
    const target = rooms[to] ?? null;
    if (here === null || target === null) return 'join';
    const count = rooms.length;
    const beside = new Set(
      [to - 1, to + 1]
        .map((at) => (bounce ? at : (at + count) % count))
        .filter((at) => at >= 0 && at < count && at !== to)
        .map((at) => rooms[at] ?? null)
        .filter((room): room is RoomId => room !== null)
    );
    if (beside.has(here)) return 'lap';
    return [...beside].some((from) => this.planner.onLeg(from, target)) ? 'lap' : 'join';
  }

  /** Where each stop of `loop` is, by stop index; null where the realm cannot settle it. */
  private loadOptions(loop: Loop | null): void {
    this.arrival.reset();
    this.options.load(loop, (stop) => this.roomOf(stop));
  }

  /** Stopped a step short of a `stopBefore` stop; Resume walks into it. */
  private stopShortOf(index: number): void {
    this.stoppingBefore = false;
    this.passedBefore = index;
    const stop = this.loop?.stops[index];
    const name = stop === undefined ? '' : splitStop(stop).name;
    this.stop(t('automation.loops.reasonStopBefore', { stop: name }), 'loop-stop-option');
  }

  /**
   * What Recovery rests up to at a Rest Up Here stop: the character's own
   * Rest To lines (`restUpTo`), named for the stop, the way a monster's wait is (`AutoCombat.waitingOn`).
   */
  restUpWait(): MobWaited | null {
    if (!this.restingUp || this.status !== 'running') return null;
    return { name: this.stopName() ?? '', wait: restUpTo(this.health) };
  }

  /** The stop's name where the running lap never rests in the room the character is in. */
  restRefusedHere(): string | null {
    return this.status === 'running' ? this.options.restRefusedAt(this.planner.hereNow()) : null;
  }

  /** The stop's name where the running lap opens no fight in the room the character is in. */
  noAttackHere(): string | null {
    return this.status === 'running' ? this.options.noAttackAt(this.planner.hereNow()) : null;
  }

  /**
   * Whether the running lap walks straight past the room the character is in:
   * a `passThrough` room, or one on a leg whose monsters pay under the loop's
   * `passBelow`. The session's move-only state, so nothing is fought, rested
   * or looted there.
   */
  runsThrough(state: CharacterState): boolean {
    return this.passingBy(state) !== null;
  }

  /** How the running lap passes this room by (`LapPassing`), or null where it stops for it. */
  private passingBy(state: CharacterState): Passing | null {
    const loop = this.loop;
    if (this.status !== 'running' || loop === null) return null;
    const here = roomAddress(state.room);
    const leg = this.leg;
    const onLeg = leg !== null && (here === null || here !== leg.to);
    return this.passing.of(
      state,
      loop,
      this.options,
      // `runsIn` is asked live: a run to the loop ends where the loop begins, mid-leg.
      onLeg && leg !== null
        ? { onLeg: true, runs: leg.runs, runsIn: this.runsIn }
        : { onLeg: false }
    );
  }

  /**
   * The stop's name where the loop runs the leg to it (`Loop.runToBosses`):
   * it, or the stop the leg leaves from, has a clock. Null where it is walked.
   */
  private runsLeg(loop: Loop, to: LoopStop): string | null {
    if (loop.runToBosses !== true) return null;
    const from = this.leftFrom === null ? undefined : loop.stops[this.leftFrom];
    return to.every !== undefined || from?.every !== undefined ? splitStop(to).name : null;
  }

  /** A leg into or out of a stop with a clock may wait for what it needs; a ring's own is skipped, as always. */
  private legNeeds(loop: Loop, to: LoopStop, leg: Route): LegNeeds {
    const from = this.leftFrom === null ? undefined : loop.stops[this.leftFrom];
    const room = this.stopRooms[this.index] ?? null;
    if (room === null || (to.every === undefined && from?.every === undefined))
      return { kind: 'go' };
    return this.events.legNeeds?.(leg, room) ?? { kind: 'go' };
  }

  private roomsOf(loop: Loop): Array<RoomId | null> {
    return loop.stops.map((stop) => this.roomOf(splitStop(stop)));
  }

  /** The room a stop of `loop` names, or null where the realm cannot settle it. */
  stopRoom(loop: Loop, stop: number): RoomId | null {
    const named = loop.stops[stop];
    return named === undefined ? null : this.roomOf(splitStop(named));
  }

  /** Where a lap places a stop: the room its name and coordinates pick out, or null. */
  roomOf(stop: Parameters<LoopPlanner['roomOf']>[0]): RoomId | null {
    return this.planner.roomOf(stop);
  }
}

/** Why the hold for `vital` ended a leg: the walker's reason, and what `onWalkEnded` knows it by. */
function legHeldFor(vital: LapVital): string {
  return vital === 'health'
    ? t('automation.loops.reasonHurt')
    : t('automation.loops.reasonDrained');
}

/** The pool still under the share `to` names, health first; an unknown figure counts as there, as unknown is not low. */
function shortOf(state: CharacterState, to: MobWait): LoopNeed | null {
  const { hp, hpMax, mana, manaMax } = state.vitals;
  if (holdsForVital(hp, hpMax, to.health, to.health, true)) return { why: 'health', to: to.health };
  if (holdsForVital(mana, manaMax, to.mana, to.mana, true)) return { why: 'mana', to: to.mana };
  return null;
}

function sameNeed(a: LoopNeed, b: LoopNeed | null): boolean {
  return b !== null && a.why === b.why && ('to' in a ? a.to : null) === ('to' in b ? b.to : null);
}
