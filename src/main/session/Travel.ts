/**
 * The session's walking, looping and running away: the one door through which
 * a route, a lap, a step back and an escape are started, resumed and stopped,
 * and what a lost connection carries. It holds what a journey still owes (the
 * route owed back, the choice to cross, the walk home) and plans through
 * `Errands`, so the walker and the loop runner never learn the world. See
 * `mudengine-session` › *Travel and errands are adapters beside the session*,
 * and `mudengine-automation`'s safety, walking and loops parts.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { AutoCombat } from '../automation/AutoCombat';
import { nextStepHere, wantsEmptyRoom } from '../automation/walk/RoomCommands';
import { runStarted } from '../automation/walk/startWords';
import type { AutoHunt } from '../automation/AutoHunt';
import type { CommandQueue } from '../automation/CommandQueue';
import { wantedFrom, type ItemErrand, type Wanted } from '../automation/ItemErrand';
import type { PartyStoppers } from '../automation/PartyStoppers';
import { plannedFetches, type PlannedFetch } from '../../shared/navigation';
import type { LightAhead } from '../automation/LightAhead';
import { LoopRetry, type LapCollect, type LoopRetryPorts } from '../automation/LoopRetry';
import type { LoopRunner } from '../automation/LoopRunner';
import type { SessionModule } from '../automation/Module';
import type { QuestRunner } from '../automation/QuestRunner';
import type { Supplies } from '../automation/Supplies';
import type { GearRecovery } from '../automation/GearRecovery';
import type { OutgrownGear } from '../automation/OutgrownGear';
import { followStop, personStop } from '../automation/personStop';
import type { HostTrips } from './hostTrips';
import type { AreaSearch } from '../automation/AreaSearch';
import type { TrainErrand } from '../automation/TrainErrand';
import {
  fightIsRunning,
  packRows,
  placedByServer,
  fightHere,
  ledMembers,
  shutBarrier,
  standingOf,
  type CharacterState,
  type FightSigns
} from '../../shared/character';
import type { PartyShortChoice, WalkKind, WalkOwed } from '../../shared/walk';
import { keysAlong, type WayKey } from '../world/navigation/partyKeys';
import { roomsEntered } from '../world/navigation/stoppers';
import type { WayLeftOut } from '../automation/walk/ports';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import type { Walker } from '../automation/Walker';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { WorldGraph } from '../world/WorldGraph';
import type { Errands } from './Errands';
import { anotherLoop, refusesToPlay, type PlayReading } from './Play';
import {
  healthFraction,
  manaFraction,
  percentText,
  type SafetyDecision
} from '../../shared/automation';
import type { Block } from '../../shared/blocks';
import type { AutomationConfig, ConfigSwitch, HeldSwitchPort } from '../../shared/config';
import { fledForgetMs, withFled, type FledEntry } from '../../shared/fled';
import { attacksFirst, mobListed, rowName, stanceHere } from '../../shared/mobRules';
import { manaRunFloor, type AfterRun } from '../../shared/safety';
import { keepsMoving, stillForEither } from '../../shared/stillness';
import { splitSpells } from '../../shared/spell-messages';
import {
  lapLegs,
  splitStop,
  type Loop,
  type LoopProgress,
  type ResumedBy
} from '../../shared/loops';
import { AutoRestBack } from './AutoRestBack';
import { switchedOn } from './switchedOn';
import { PartyHoldReport } from './PartyHoldReport';
import { PartyRemoval } from './PartyRemoval';
import { PartyWait } from './PartyWait';
import type { SessionSink } from './SessionSink';
import type { SaidWaitReason } from '../../shared/remotes';
import { COMEBACK, ComeBack } from './ComeBack';
import { CombatWhileHeld } from './CombatWhileHeld';
import { backLeg, settleBack } from './trailBack';
import { inviteIntent } from '../automation/PartyRegroup';
import { ParWhileWaiting } from '../automation/ParWhileWaiting';
import { recordOf } from '../../shared/players';
import type { PortalsShut } from '../../shared/portalsShut';
import { KeptResume, deadlySteps, keptWords } from './KeptResume';
import { KeyBuying } from './KeyBuying';
import { askedCounter } from './askedCounter';
import { LegFetch } from './LegFetch';
import { lapFetch, retryHeld } from './lapRetry';
import { roomNameOf } from './roomName';
import { RunLanding } from './runLanding';
import { deadlyTraps } from './trapsOut';
import { FareCash, type FareCashStart } from './FareCash';
import { PressOwed } from './PressOwed';
import type { RaftDrop } from '../automation/RaftDrop';
import { lapAhead, raftDropFor, type RaftDropWiring } from './raftDropFor';
import { LapLegReads } from './LapLegReads';
import { LapStartPlan, type LapAsked } from './LapStartPlan';
import { GoingRound } from './GoingRound';
import { ChosenRoute } from './ChosenRoute';
import { portalRefusal, portalWords } from './portalAsk';
import { outfitLines } from './outfitLines';
import { keyWant, PartyKeys, type PartyKeysParts } from './PartyKeys';
import {
  StopperOutfit,
  stopperWant,
  type OutfitVerdict,
  type StopperOutfitParts
} from './StopperOutfit';
import type { RemoteEvents, Remotes } from '../automation/Remotes';
import type { RoomHazards } from './RoomHazards';
import { LeaveHarm } from './LeaveHarm';
import { HealFirst, type HealFirstParts, type HealHold } from './HealFirst';
import { ReturnToMember } from './ReturnToMember';
import { describedRoom } from './DescribedRoom';
import { AimedHold } from './AimedHold';
import { holdsMovement } from '../../shared/spellcraft';
import { packHolds } from '../../shared/quests';
import type { Movement, MovementConfirm, MovementStart, WalkStart } from '../../shared/movement';
import { carriedRoute, type CarriedRoute, type KeptHangUp } from '../../shared/underway';
import { stepsExpected } from '../../shared/randomLanding';
import { stoppedAs } from '../../shared/stopShort';
import {
  afflictionHolding,
  landed,
  stillFled,
  type FledRoom,
  type UnfinishedRoute,
  type WalkBound
} from '../../shared/walk';
import {
  asDirection,
  redrawnWay,
  coinWords,
  DIRECTION_NAME,
  fareOverShare,
  fareRoom,
  fareShortfall,
  itemsDemanded,
  itemsDemandedAlong,
  newDemands,
  OPPOSITE,
  roomAddress,
  roomId,
  trapOn,
  type Direction,
  type RoomId,
  type Route,
  type RouteStep,
  type TrailStep,
  type WantedItem
} from '../../shared/world';

/** `escapeRefusalSaid` for a character nothing is taking anywhere, which no room key can equal. */
const STAYING = '\0staying';
/** `escapeRefusalSaid` for a character following a party leader. */
const FOLLOWING = '\0following';
const RUN: DecisionKind = 'run-away';
const DOOR: DecisionKind = 'run-open-door';
const HOME: DecisionKind = 'run-to-room';

/**
 * How well the client knows the exit it is running through. See
 * `wayOut`, which is where the ladder is written out.
 *
 * Reported rather than kept: it goes into the notice, so a player watching the
 * console can tell *retracing north* from *taking the only exit the server
 * printed*, and into `AutomationSnapshot.safety` so it survives the scrollback.
 */
type EscapeRung = 'unfollowed' | 'retrace' | 'doubles-back' | 'known' | 'printed';

/** A way out: the direction, the rung that chose it, and for `unfollowed` the room it reaches. */
type WayOut =
  | { direction: Direction; how: 'unfollowed'; room: string }
  | { direction: Direction; how: Exclude<EscapeRung, 'unfollowed'> };

/**
 * One sentence per rung, so the console says which one answered.
 *
 * A switch of literal `t()` calls rather than a rung → key map, because
 * `i18n-coverage.test.ts` reads literal calls out of the source and a lookup
 * would be a dynamic one — which the same test fails the build for, and rightly:
 * a key nothing literally asks for is a key nobody can tell is dead. The cases
 * are exhaustive over `EscapeRung`, which the compiler checks.
 */
function escapeNotice(out: WayOut, why: string): string {
  const { direction } = out;
  switch (out.how) {
    case 'unfollowed':
      return t('session.safety.escapeUnfollowed', { direction, room: out.room, why });
    case 'retrace':
      return t('session.safety.escapeRetrace', { direction, why });
    case 'doubles-back':
      return t('session.safety.escapeDoublesBack', { direction, why });
    case 'known':
      return t('session.safety.escapeKnown', { direction, why });
    case 'printed':
      return t('session.safety.escapePrinted', { direction, why });
  }
}

/**
 * Whether an exit wants something before it will let anybody through.
 *
 * A sort key, never a filter: a shut door is one refusal away from being an
 * exit, and every rung below the trail is a room the character has never seen
 * anyway. Preferring the plain one costs nothing and taking the noted one
 * beats standing in the room.
 */
function encumbered(exit: { note: string | null; requirement?: unknown }): boolean {
  return exit.note !== null || (exit.requirement ?? null) !== null;
}

/**
 * The leg an errand walks the character on: said, never the player's asking,
 * held while hurt, picked up after a fight and never started in one, and owed
 * to nobody across a lost connection. The kit's, the trainer's, a quest's and
 * the item errand's (`walkLegTo`).
 */
/** A trip the character can be on, and how a walk back for a member gives it up, said as `why`. */
interface Trip {
  busy(): boolean;
  giveUp(why: string): void;
  /** Whether it goes by a lap of its own, which the party stops and resumes as any lap. */
  byLap?(): boolean;
}

export const ERRAND_LEG = {
  quiet: false,
  asked: false,
  holdWhenHurt: true,
  resumeAfterFight: true,
  whileFighting: false,
  resumeAfterLoss: false,
  kind: 'trip'
} as const;

/** What the journeys are walked, planned and fought with. */
export interface TravelParts {
  readonly tracker: Pick<
    CharacterTracker,
    'current' | 'pendingMoves' | 'trail' | 'wayBackFrom' | 'retraced' | 'players'
  >;
  readonly world:
    Pick<WorldGraph, 'byId' | 'item' | 'spellById' | 'everyRoom' | 'itemSources'> | undefined;
  readonly errands: Pick<
    Errands,
    | 'planFromHere'
    | 'legForState'
    | 'stopRoom'
    | 'legWithin'
    | 'planTo'
    | 'routeBetween'
    | 'travellerNow'
    | 'reachKey'
    | 'lapTraveller'
    | 'findStop'
    | 'shun'
    | 'boughtTo'
    | 'priceAt'
    | 'legsThrough'
    | 'lapLegWithin'
    | 'lapLegPlanned'
    | 'fareOf'
    | 'cashFrom'
    | 'nearestRoom'
    | 'spellsHold'
    | 'portalsOf'
    | 'portalsUnagreed'
    | 'asked'
    | 'nearestAhead'
    | 'refusedWays'
    | 'itemSources'
  >;
  /** A room's spell against the character: what a way wants carried, where it is sold, whether it hurts. */
  readonly roomHazards: Pick<
    RoomHazards,
    'stoppersAlong' | 'partyStoppersAlong' | 'counterFor' | 'roomHurts' | 'hurtsHere'
  >;
  readonly queue: Pick<CommandQueue, 'enqueue' | 'offer' | 'cancel'>;
  readonly walker: Pick<
    Walker,
    | 'start'
    | 'stop'
    | 'forgetWay'
    | 'walking'
    | 'remaining'
    | 'holding'
    | 'waitsOnMember'
    | 'progress'
    | 'journey'
    | 'unfinished'
    | 'keptRoute'
    | 'noteEscaped'
    | 'restate'
  >;
  readonly loops: Pick<
    LoopRunner,
    | 'progress'
    | 'start'
    | 'reserveRun'
    | 'stop'
    | 'resume'
    | 'restate'
    | 'release'
    | 'noteErrand'
    | 'noteErrandOver'
    | 'noteEscaped'
    | 'notePvpWindow'
    | 'noteOnline'
    | 'carried'
    | 'heading'
    | 'headingKind'
    | 'runsThrough'
    | 'avoided'
    | 'strayedFrom'
    | 'place'
    | 'lapRun'
    | 'joining'
  >;
  readonly combat: Pick<AutoCombat, 'willFight' | 'alsoFight' | 'stopFighting'>;
  readonly supplies: Pick<
    Supplies,
    'current' | 'considerBeforeWalk' | 'replaced' | 'abandon' | 'fetch'
  >;
  /** The leader's question to each member about a room's spell on the way, and `@do` (todo 20261021-1200-01). */
  readonly remotes: Pick<
    Remotes,
    | 'ask'
    | 'away'
    | 'leftBehind'
    | 'listedAway'
    | 'outForGood'
    | 'takeBack'
    | 'removed'
    | 'hungUp'
    | 'partyOf'
    | 'letGo'
    | 'regrouping'
    | 'releaseRegroup'
    | 'stopRegroup'
    | 'whereUnsettled'
    | 'whereLocated'
  > & {
    stoppers: StopperOutfitParts['stoppers'] &
      PartyKeysParts['stoppers'] &
      Pick<PartyStoppers, 'used'>;
  };
  readonly trainLevel: Pick<TrainErrand, 'busy' | 'abandon'>;
  readonly outgrown: Pick<OutgrownGear, 'busy' | 'abandon'>;
  readonly recoverGear: Pick<GearRecovery, 'busy' | 'deciding'>;
  readonly hostTrips: Pick<HostTrips, 'busy' | 'stoppable' | 'abandon' | 'stop' | 'giveUp'>;
  readonly areaSearch: Pick<AreaSearch, 'busy' | 'abandon' | 'stop'>;
  readonly hunt: Pick<AutoHunt, 'noteStopped' | 'noteLapStopped'>;
  readonly itemErrand: Pick<ItemErrand, 'running' | 'byLap' | 'collect' | 'acquire' | 'abandon'>;
  readonly questRunner: Pick<QuestRunner, 'running' | 'abandon'>;
  /** A light bought before a dark lap (todo 11). */
  readonly light: Pick<LightAhead, 'beforeLap' | 'settle'>;
  /** A monster's blow the state does not show as a fight yet (`fightHere`). */
  readonly signs: FightSigns;
  /** The heal a run for health waits for. See `HealFirst`. */
  readonly heal: HealFirstParts['heal'];
  readonly castRound: HealFirstParts['round'];
  /**
   * What a raft is kept for, and the route worker: a long way without one
   * (`RaftDrop`) and a loop's steps as it starts (`LapStartPlan`) are planned on it.
   */
  readonly raft: Pick<RaftDropWiring, 'quests' | 'worker'>;
}

/** What the session that built this answers for it. */
export interface TravelSession {
  /** The automation settings as last loaded. */
  config(): AutomationConfig;
  /** An extension is scripting the character (`SessionExtensions.driving`). */
  driven(): boolean;
  /** Only the walk acts here: a timed passage (`TimedPassage`), or `Travel.movesOnly`. */
  moveOnly(state: CharacterState): boolean;
  /**
   * What the character is doing about going anywhere, read through the
   * session's own getter: one door onto the fact, the one every reader and
   * `sessionHarness.ts`'s `underWay` go through.
   */
  movement(): Movement;
  /** A loop this character's options define. See `SessionManager.loopNamed`. */
  loopNamed(name: string): Loop | undefined;
  /** What is still waiting of the talk box's lines. See `SessionManager.dropTyped`. */
  dropTyped(died: boolean): void;
  notice: NoticeSink;
  /** A safety decision, for the trace. */
  decided(decision: SafetyDecision): void;
  /**
   * What became of a run the hang-up waited on, where the hang-up would go
   * now (`Safety.afterRun`): `caught` is no second run on the same line,
   * `followed` is the next run at once.
   */
  hangUpAfterRun(state: CharacterState): AfterRun | null;
  /** The teleport (`FleeGoto`): whether it goes instead of a run, and asked when the heal before them ran out of time. */
  teleport(): {
    insteadOfRun(state: CharacterState): boolean;
    consider(state: CharacterState): void;
  };
  /** The hang-up asked again, after the run, when the heal before them ran out of time (`HealFirst`). */
  askHangUp(state: CharacterState): void;
  /** A step out of an unplaced room, where the realm has no locate word (`PlacingStep`). */
  stepToBePlaced(): void;
  /** The room found for a stopped lap's next try (`findingRoom`). */
  findRoom: LoopRetryPorts['findRoom'];
  /** The monsters this character ran from, and the list as it stands after a run (`Belongings`). */
  fled(): readonly FledEntry[];
  keepFled(entries: readonly FledEntry[]): void;
  /**
   * Write one automation switch into the character's file and read it back
   * before returning. Whether it was written.
   */
  switchAutomation(name: ConfigSwitch, on: boolean): boolean;
  /** The switches the session holds: auto-combat, which a run turns off and an arrival back on. */
  switches: HeldSwitchPort;
  /** The window's push of the party's stop. */
  sink: Pick<SessionSink, 'partyHold'>;
}

/** Why the client moves a character nowhere on its own: a leader decides, or nothing takes it anywhere. */
type InPlace = { kind: 'following'; leader: string } | { kind: 'stopped' };

/** A lap's stops, and its steps through them from where the character stands. */
interface LapSteps {
  steps: RouteStep[];
  stops: RoomId[];
}

/** The reason words for staying put, one spelling for the escape's trace and every other reader. */
function reasonFor(held: InPlace): string {
  return held.kind === 'following'
    ? t('session.safety.escapeFollowingReason', { leader: held.leader })
    : t('session.safety.escapeStayingReason');
}

/** The window's presses that are `Travel`'s alone, as the session hands them out, and the party's stop. */
export type WindowMoves = Pick<
  Travel,
  | 'collectThenWalk'
  | 'acquireItem'
  | 'walkOnWithoutParty'
  | 'answerPartyShort'
  | 'partyRemoval'
  | 'partyHold'
>;

export class Travel implements SessionModule {
  private readonly tracker: TravelParts['tracker'];
  private readonly world: TravelParts['world'];
  private readonly errands: TravelParts['errands'];
  private readonly queue: TravelParts['queue'];
  private readonly walker: TravelParts['walker'];
  private readonly loops: TravelParts['loops'];
  private readonly combat: TravelParts['combat'];
  private readonly supplies: TravelParts['supplies'];
  private readonly remotes: TravelParts['remotes'];
  private readonly roomHazards: TravelParts['roomHazards'];
  private readonly trainLevel: TravelParts['trainLevel'];
  private readonly outgrown: TravelParts['outgrown'];
  private readonly recoverGear: TravelParts['recoverGear'];
  private readonly hostTrips: TravelParts['hostTrips'];
  private readonly areaSearch: TravelParts['areaSearch'];
  private readonly hunt: TravelParts['hunt'];
  private readonly itemErrand: TravelParts['itemErrand'];
  private readonly questRunner: TravelParts['questRunner'];
  private readonly light: TravelParts['light'];
  /**
   * When an escape was last *asked for*, so a failed one is retried rather than
   * spammed. Armed whether or not a way out was found.
   */
  private lastAskedToEscape = 0;
  /**
   * When an escape last landed in another room. A monster that follows is
   * run from again at once rather than after `cooldownMs`, which exists for
   * a way out that failed: the thug that killed Soul followed and landed two
   * blows inside the three seconds the cooldown held the second run.
   */
  private landedAt = 0;
  /**
   * The room and the health the last escape landed with. A monster that walks
   * in behind it is run from before it swings, whatever the hang-up is set to:
   * the Lord of the Hunt followed Festus in the second he landed at 20%, and
   * the next run waited four seconds for its blow (2026-12-24).
   */
  private readonly gotOut = new RunLanding();
  /** How many escapes have landed this session: `Safety` reads a run's answer off it. */
  private landed = 0;
  /**
   * This fight has been run from: the character is going somewhere until it
   * is over, so a second run is not refused for a walk the first one stopped
   * (`goingSomewhere`).
   */
  private ranThisFight = false;
  /**
   * When a move was last actually sent to get out of a fight. Zero for never.
   *
   * **Two clocks, because they answer two questions**, and they used to be one
   * number: the cooldown on *asking* and the window in which a move is *in
   * flight*. That was harmless while the escape always enqueued something — and
   * became a defect the moment it could decide to send nothing, because
   * `isRetreating()` reads this one and everything that could keep a character
   * alive is gated on it: auto-combat and retaliation stand down, and so do the
   * heal, the potion, the cures, the blessings and `mayRest`. A room with no
   * exit the client can name would have printed *Standing and fighting* every
   * three seconds while having just switched fighting, healing and resting off
   * — the notice saying the opposite of what the code did.
   */
  private lastEscapeSent = 0;
  /**
   * The escape's last refusal, as room, reason and what happens instead, so
   * it is said once rather than on every prompt of the fight it refused out
   * of (todo 00: a dog's twenty-five seconds printed it five times). Cleared
   * by an escape that goes, and by the fight ending.
   */
  private escapeRefusalSaid: string | null = null;
  /**
   * The monster an `escape` row names that the retreat switch left standing
   * in the room, by key, so the refusal is said once while it stays (818).
   */
  private dreadSaid: string | null = null;
  /** Whether a player's walk buys a key for a shorter way (todo 02). */
  private readonly keyBuying: KeyBuying;
  private readonly keptResume: KeptResume;
  /**
   * The escape whose answer has not come: the direction sent, by when, how
   * many times its door has been opened, and every direction tried from this
   * room. A declared postcondition, as `Walker` arms `expecting` — the escape
   * used to be complete the moment the byte left, and `The door is closed!`
   * was recorded as an escape (todo 06, 2026-09-12). See `settleEscape`.
   */
  private escapeAwaiting: {
    direction: Direction;
    how: EscapeRung;
    why: string;
    deadline: number;
    opened: number;
    tried: Set<Direction>;
  } | null = null;
  /**
   * Rooms this character has run out of, newest last, while the fight it ran
   * from is still going.
   *
   * **The escape must not retrace its own escape.** `CharacterTracker.trail`
   * records every confirmed move whoever sent it, which is the whole point of
   * it — and the escape's own move is one of those. So one second after running
   * `s` out of a lair, `wayBackFrom` names that very step and the reverse of it
   * is `n`, back through the door: the client runs out, walks in, runs out,
   * walks in, at cooldown speed. That is the cave-worm oscillation measured on
   * a loop (`logs/2026-09-02_09-58-25_festus.mudcap.jsonl`) reproduced inside
   * the escape, with no `escapeSettleMs` hold to stop it and a 100%-follower
   * monster — 374 rows of the shipped realm — to make it certain.
   *
   * **Each entry carries the moment it was run out of, and is forgotten on a
   * clock rather than on an instant** (todo 12, 2026-09-12). The clear used to
   * read *not in combat and no recorded attackers*, which a fight against two
   * monsters manufactures for free: `*Combat Off*` names the death of the
   * current **target**, not the end of the fight, and the dead leave
   * `attackers` with the kill — so between one champion dying and the second
   * swinging again, a two-monster fight is indistinguishable from no fight at
   * all. The list emptied there, and the next escape picked the room it had
   * fled three seconds earlier. Four reproductions, three areas, four deaths.
   * The protection was strongest against one monster and absent against
   * several, which is exactly backwards.
   *
   * So two things must hold before a room is safe to walk back into: nothing
   * is fighting by `fightIsHere`'s standard — the one `Recovery` already
   * applies for the same reason, a hazard that is real while momentarily
   * unrecorded — **and** the escape is old enough that the fight it ran from
   * cannot still be the fight in progress (`tuning.walk.ranFromForgetMs`).
   *
   * Bounded in length too, because a chain of escapes must avoid every room in
   * it: running A→B→C and then back into A is the same mistake one link
   * longer.
   */
  private ranFrom: FledRoom[] = [];
  /** A `safe-haven` walk home waiting for the fight to end; see `walkHomeIfDue`. */
  private retreat: { room: string; armedAt: number; from: string | null } | null = null;
  /**
   * The safe room a walk home is under way to. A fight on the way ends that
   * walk (`resumeAfterFight: false`), and re-arming `retreat` there keeps the
   * journey going after it and keeps the character going somewhere (todo 03).
   */
  private homeward: string | null = null;
  /**
   * Where a route the player was walking still owes them, across a closed
   * connection or a relaunch. See `pickUpAfterLoss`.
   *
   * Taken from `Walker.journey` at the moment the socket goes, or from the
   * character's record at the first dial (`owe`), and
   * spent the first time the character is back in the realm and placed, or
   * dropped when anything supersedes it: a new walk, leaving the realm, a dial
   * to a different realm. The loop keeps its own place (`LoopRunner.carried`);
   * this is the one journey with nobody else holding its destination.
   */
  private journey: CarriedRoute | null = null;
  /** The hangup `hangingUp` kept for the record (`CarryOver`); the next dial ends it. */
  private hangUpKept: KeptHangUp | null = null;
  /** The record's writer, set at composition (`writeWith`). */
  private writeRecord: () => void = () => {};
  /**
   * The exits the player chose to walk round for the party, tied to the
   * destination, cleared on arrival and never lent to a lap's leg. See `GoingRound`.
   */
  private readonly round = new GoingRound();
  /** The way the player chose, which every replan of their walk joins again (issue 26). */
  private readonly chosen: ChosenRoute;
  /**
   * A route the player asked for that a supply errand went shopping instead of.
   *
   * The errand's own reason for existing is that the character is about to go
   * somewhere, so it takes the character first and hands it back — the same
   * bargain `LoopRunner.noteErrand` strikes with a lap. Kept as the destination
   * rather than the route, because the character is somewhere else by the time
   * it is owed and the way back is planned from where it stands.
   *
   * Dropped by anything that supersedes it: another route asked for, a death
   * (`stopGoingAnywhere`), leaving the realm. Deliberately **not** dropped by
   * `WalkerEvents.destination` as `journey` is — the errand's own legs each
   * fire it, and clearing there would forget the route the moment it was owed.
   */
  private errandOwes: CarriedRoute | null = null;
  /**
   * A back press that is being walked: the trail entry it is walking back over.
   *
   * The **entry** is the mark, because the way back may be several steps and
   * each of them records itself on the trail — so what has to be given up on
   * arrival is that entry and everything after it. A length would name a
   * different move once the trail is at `trailSteps` and every push shifts the
   * oldest off. See `stepBack` and `CharacterTracker.retraced`.
   */
  private steppingBack: { step: TrailStep; steps: number } | null = null;
  /**
   * The player's route a back press stepped off, there for Play until a route
   * or a lap starts (the user, 2026-11-07: after stepping back, Play resumed
   * nothing). `backSteps` is how far the back presses walked since the
   * movement stopped: wander the player chose, so Play never asks about it.
   */
  private steppedOff: UnfinishedRoute | null = null;
  private backSteps = 0;
  /**
   * Whether the party's stop holds a trip's walk where it stands (`Holds`'
   * `party` hold). Ended, a trip plans its
   * leg again and walks on: Rayzor's shop trip left a webbed Brakkle in the
   * Fungus Forest and stood in the Curio Shop after (OCI, 2026-11-07).
   */
  private heldTrip = false;
  /** `trips`, built on first read: every module it names is built by then. */
  private tripRows: Trip[] | null = null;
  /**
   * Whether `pickUpAfterLoss` has said, this connection, that it is waiting
   * for the room. Once, because the entry probe is what asks, and this is only
   * ever waiting for the answer; reset at `connect` and on leaving the realm.
   */
  private saidWaitingToBePlaced = false;
  /** Whether the walk in progress is one the player asked for. See `startAsked`. */
  private walkAsked = false;
  /** And whether it was asked for with *Run it*: auto-combat off until it arrives (todo 06). */
  private walkRun = false;
  /** A run under way turned auto-combat off: kept across a launch (`Underway`), ended with the run. */
  private combatHeldOff = false;
  /** True only inside `startAsked`'s own `Walker.start`. See `walkStarted`. */
  private startingAsked = false;
  /**
   * The monsters of the rooms the asked walk must empty (`Route.fights`),
   * fought whatever the odds while it runs: the panel showed them and the
   * player chose to go (the user, 2026-10-03). See `clearFor`.
   */
  private clearing: readonly string[] = [];
  /** Who the party waits for, and the one clock on it (todo 831). See `PartyWait`. */
  private readonly partyWait: PartyWait;
  /** That stop as the Party card draws it. See `PartyHoldReport`. */
  readonly partyHold: PartyHoldReport;
  /** The Party card's remove button and its undo. See `PartyRemoval`. */
  readonly partyRemoval: PartyRemoval;
  /** The party list on a clock while the party is stopped for a member's bar. See `ParWhileWaiting`. */
  private readonly parWhileWaiting: ParWhileWaiting;
  /** A member's `@comeback` walked back for. See `ComeBack`. */
  private readonly comeBack: ComeBack;
  /** Waiting for a member the lap waits on in the room they were last seen in. */
  private readonly returnToMember: ReturnToMember;
  private readonly aimedHold: AimedHold;
  private readonly signs: FightSigns;
  /** One heal before a run for health. See `HealFirst`. */
  private readonly healFirst: HealFirst;
  /** Auto-Rest put back on at each walk, loop, arrival and connection (todo 148). */
  private readonly autoRest: AutoRestBack;
  /** Everyone walking a way carries what stops its room spells first. See `StopperOutfit`. */
  private readonly outfit: StopperOutfit;
  /** Everyone walking a way carries what its `Item:` exits ask for, or the player chooses. See `PartyKeys`. */
  private readonly partyKeys: PartyKeys;
  /** A raft nothing ahead needs is dropped, to sneak or as a loop starts. See `RaftDrop`. */
  private readonly raft: RaftDrop;
  /** A loop's start that waits while its steps are planned off this thread. See `LapStartPlan`. */
  private readonly lapPlan: LapStartPlan;
  /** A fare the purse is short for, drawn at a bank before the walk. See `FareCash`. */
  private readonly fareCash: FareCash;
  /** A route asked for with a move unanswered, asked again where the move ends. See `PressOwed`. */
  private readonly pressOwed: PressOwed;
  private readonly leaveHarm: LeaveHarm;
  /** Auto-combat on while a run waits a condition out. See `CombatWhileHeld`. */
  private readonly heldCombat: CombatWhileHeld;
  /** A lap that stopped on failed legs, tried again. The session hands it the lap's events. */
  readonly retry: LoopRetry;
  /** A running lap's boss leg waits here while its items are fetched. */
  readonly legFetch: LegFetch;
  /** When the realm's teleport went that has not landed or been refused; 0 for none. */
  private teleportAt = 0;

  constructor(
    parts: TravelParts,
    private readonly session: TravelSession
  ) {
    this.tracker = parts.tracker;
    this.world = parts.world;
    this.errands = parts.errands;
    this.queue = parts.queue;
    this.walker = parts.walker;
    this.loops = parts.loops;
    this.combat = parts.combat;
    this.supplies = parts.supplies;
    this.remotes = parts.remotes;
    this.roomHazards = parts.roomHazards;
    this.trainLevel = parts.trainLevel;
    this.outgrown = parts.outgrown;
    this.recoverGear = parts.recoverGear;
    this.hostTrips = parts.hostTrips;
    this.areaSearch = parts.areaSearch;
    this.hunt = parts.hunt;
    this.itemErrand = parts.itemErrand;
    this.questRunner = parts.questRunner;
    this.light = parts.light;
    this.signs = parts.signs;
    this.healFirst = new HealFirst({
      heal: parts.heal,
      round: parts.castRound,
      // As `act()` asks them: the run, the teleport, then the hang-up, which a caught run leaves to go.
      lapse: () => {
        this.considerEscape(this.tracker.current);
        this.session.teleport().consider(this.tracker.current);
        this.session.askHangUp(this.tracker.current);
      }
    });
    this.partyHold = new PartyHoldReport((hold) => session.sink.partyHold?.(hold));
    this.partyWait = new PartyWait({
      pauseMoving: (why) => this.pauseMoving(why, 'party-wait'),
      stopped: () => this.movementStopped(),
      resume: (who, walked = null) => this.resumeMoving(who, walked),
      release: (why) => this.loops.release(why),
      notice: (message, decision) => this.session.notice(message, decision),
      waitMinutes: () => this.automationConfig.party.waitMinutes,
      walkingAsked: () => this.walker.walking && this.walker.progress.asked,
      letGo: (who) => this.remotes.letGo(who),
      leftBehind: (who) => {
        this.session.notice(t('session.comeBack.leftBehind', { who }), COMEBACK);
        this.remotes.leftBehind(who, this.tracker.current, true);
        this.comeBack.asked(who, this.tracker.current);
      },
      report: (facts) => this.partyHold.update(facts),
      removed: (who) => this.remotes.removed(who),
      hungUp: (who) => this.remotes.hungUp(who)
    });
    this.parWhileWaiting = new ParWhileWaiting(
      this.queue,
      () => this.automationConfig,
      () => this.partyWait.holdingForABar || this.walker.waitsOnMember
    );
    this.heldCombat = new CombatWhileHeld({
      owedByRun: () => this.combatHeldOff,
      walking: () => this.walker.walking,
      waitsOut: (state) =>
        afflictionHolding(state.afflictions, this.automationConfig.movement) !== null,
      switches: session.switches,
      notice: (message) => this.session.notice(message)
    });
    this.comeBack = new ComeBack({
      trail: () => this.tracker.trail,
      retraced: (step) => this.tracker.retraced(step),
      lastSeen: (who) => recordOf(this.tracker.players, who)?.lastRoom ?? null,
      plan: (to, onFoot) => this.errands.planFromHere(to, { onFoot }),
      moveInFlight: () => this.tracker.pendingMoves > 0,
      // Nobody's asked route, so a stopped lap stays the movement play picks up (`movementOf`).
      walk: (route) => this.walker.start(route, this.tracker.current, { asked: false }),
      stopWalk: (why) => this.walker.stop(why),
      backPressOut: () => this.steppingBack !== null,
      makeWay: (who) => this.giveUpTripsFor(who),
      refusal: () => (this.recoverGear.busy ? t('session.comeBack.gearFirst') : null),
      pause: (why) => this.pauseMoving(why, COMEBACK),
      unfinished: () => (this.session.movement().kind === 'route' ? this.walker.unfinished : null),
      resume: (who, walked) => this.resumeMoving(who, walked),
      partyWaiting: () => this.partyWait.holding,
      invite: (who) =>
        this.queue.enqueue(
          inviteIntent(who, t('session.comeBack.inviteReason', { who }), COMEBACK)
        ),
      awaitJoin: (who) => {
        // One the realm still lists prints no join line: the wait for them `away` is what holds.
        if (!this.remotes.listedAway(who)) this.partyWait.pace(who, false, 'invited');
      },
      rooms: () => this.automationConfig.party.comebackRooms,
      notice: (message, decision) => this.session.notice(message, decision)
    });
    this.returnToMember = new ReturnToMember({
      lastSeen: (who) => recordOf(this.tracker.players, who)?.lastRoom ?? null,
      asking: (who) => this.remotes.whereUnsettled(who),
      located: (who) => this.remotes.whereLocated(who),
      holding: () => this.partyWait.holdingOnlyForAway,
      fighting: (state) => fightHere(state, this.signs, Date.now()),
      moving: () =>
        // A trip the party's wait holds stands still, so it is no reason to put the walk back off.
        (this.walker.walking && (!this.holdsWalkForParty() || this.recoverGear.busy)) ||
        this.comeBack.active ||
        this.leaveHarm.underWay ||
        this.steppingBack !== null,
      hurts: (room) => this.roomHazards.roomHurts(room) !== null,
      // Never in a room on a timer, where no rest is taken to recover with (`keepsMoving`).
      recovering: (state) =>
        !keepsMoving(state) &&
        stillForEither(
          state.vitals,
          this.automationConfig.health,
          true,
          tuning().loop.resumeMarginWhenUncapped
        ),
      rooms: () => this.automationConfig.party.comebackRooms,
      walkTo: (who, to, limit) =>
        this.comeBack.askedTo(who, to, this.tracker.current, () => {}, { limit }),
      notice: (message, decision) => this.session.notice(message, decision)
    });
    this.aimedHold = new AimedHold({
      holds: (spell) => holdsMovement(this.world?.spellById(spell)),
      pace: (who, waiting, said) => this.partyWait.pace(who, !waiting, 'asked', said, 'held'),
      waiting: (who) => this.partyWait.waitsFor(who, 'asked')
    });
    this.partyRemoval = new PartyRemoval({
      state: () => this.tracker.current,
      queue: this.queue,
      remotes: this.remotes,
      wait: this.partyWait,
      comeBack: this.comeBack,
      aimedHold: this.aimedHold,
      report: this.partyHold,
      notice: (message, decision) => this.session.notice(message, decision)
    });
    this.autoRest = new AutoRestBack(session);
    this.keyBuying = new KeyBuying({
      choices: () => this.automationConfig.movement,
      boughtTo: (route) => this.errands.boughtTo(route),
      priceAt: (name, room) => this.errands.priceAt(name, room),
      listPack: () =>
        this.queue.enqueue({
          decision: 'key-buy',
          command: 'i',
          priority: 'probe',
          coalesceKey: 'probe:i',
          expiresAt: Date.now() + tuning().queue.unreadRetryMs,
          reason: t('session.walk.keys.reasonPack')
        }),
      notice: (message) => this.session.notice(message, 'key-buy')
    });
    this.keptResume = new KeptResume({
      walker: this.walker,
      reachKey: () => this.errands.reachKey(),
      here: () => roomAddress(this.tracker.current.room),
      deadly: (route) =>
        deadlySteps(
          route,
          this.errands.travellerNow(this.tracker.current),
          (room) => this.world?.byId(room),
          tuning().world.deadlyRun
        )
    });
    this.outfit = new StopperOutfit({
      stoppers: this.remotes.stoppers,
      counterFor: (items) =>
        this.roomHazards.counterFor(items) ??
        askedCounter(items, {
          item: (id) => this.world?.item(id),
          asks: (item) => this.errands.itemSources(item, null).asks
        }),
      priceAt: (name, room) => this.errands.priceAt(name, room),
      fetch: (row, state) => this.supplies.fetch(row, state),
      askFor: ({ item, room, asked: { say } }, count, state) => {
        const from: PlannedFetch = { step: { kind: 'ask', item, room, say }, moves: 0 };
        return this.itemErrand.collect([{ ...item, count, from }], null, state);
      },
      fetching: () => this.supplies.current !== null || this.itemErrand.running,
      ...outfitLines(this.queue),
      tellDo: (who, command) =>
        this.remotes.ask(who, 'do', this.tracker.current, command, 'party-stoppers'),
      walkTo: (room) => this.walkLegTo(room),
      walking: () => this.walker.walking,
      notice: (message, decision) => this.session.notice(message, decision),
      // Its one decision is a refusal: the route it held is owed no longer.
      decided: (decision) => {
        this.errandOwes = null;
        this.session.decided(decision);
      }
    });
    this.raft = raftDropFor({
      ...{ tracker: this.tracker, world: this.world, errands: this.errands, queue: this.queue },
      ...{ walker: this.walker, loops: this.loops, hazards: this.roomHazards, ...parts.raft },
      config: () => this.automationConfig,
      movement: () => this.session.movement(),
      taken: () =>
        this.errandUnderWay() ||
        this.legFetch.busy ||
        this.escaping ||
        this.partyHolds() ||
        this.errandOwes !== null,
      notice: (message, decision) => this.session.notice(message, decision)
    });
    this.lapPlan = new LapStartPlan({
      legs: new LapLegReads({ errands: this.errands, worker: parts.raft.worker }),
      here: () => roomAddress(this.tracker.current.room),
      notice: (message, decision) => this.session.notice(message, decision)
    });
    this.chosen = new ChosenRoute({
      nearestAhead: (ahead, shut) => this.errands.nearestAhead(ahead, shut),
      refused: () => this.errands.refusedWays(),
      uses: (steps) => this.itemsUsed(steps, false),
      everyone: (steps) => this.itemsUsed(steps, true),
      portalsOf: (steps) => this.errands.portalsOf(steps),
      itemName: (item) => this.world?.item(item)?.name,
      notice: (message, decision) => this.session.notice(message, decision)
    });
    this.partyKeys = new PartyKeys({
      stoppers: this.remotes.stoppers,
      getFor: (want, state, retry, { answered, failed }) => {
        const owed = this.errandOwes;
        const keep = (): void => {
          // Owed still: the player's choice walks it on.
          this.errandOwes = owed;
          failed();
        };
        return this.outfit.consider([want], state, false, retry, { answered, failed: keep }).kind;
      },
      goRound: (exits) => {
        const to = this.errandOwes?.to;
        if (to !== undefined) this.round.add(to, exits);
        // The player's Walk Another Way is a choice of way: the one round them is chosen next.
        if (to !== undefined) this.chosen.clear();
        return to !== undefined;
      },
      notice: (message, decision) => this.session.notice(message, decision)
    });
    this.fareCash = new FareCash({
      queue: this.queue,
      cashFrom: (need, then) => this.errands.cashFrom(need, then),
      routeTo: (room) => this.errands.planFromHere(room, {}, ERRAND_LEG.kind),
      walk: (route) => this.walker.start(route, this.tracker.current, ERRAND_LEG),
      walking: () => this.walker.walking,
      moveInFlight: () => this.tracker.pendingMoves > 0,
      escaping: () => this.escaping,
      notice: (message, decision) => this.session.notice(message, decision)
    });
    this.pressOwed = new PressOwed({
      moveInFlight: () => this.tracker.pendingMoves > 0,
      walk: (route, run) => this.walkPlan(route, run),
      notice: (message) => this.session.notice(message)
    });
    this.leaveHarm = new LeaveHarm(
      { ...parts, hazards: parts.roomHazards },
      {
        config: () => this.automationConfig,
        escaping: () => this.escaping || this.teleportAt > 0,
        waitedForHere: (state) => this.partyWait.waitedForHere(state),
        notice: (message, decision) => this.session.notice(message, decision),
        decided: (decision) => this.session.decided(decision)
      }
    );
    this.retry = new LoopRetry({
      tries: () => this.automationConfig.walk.retryFailedLoop,
      state: () => this.tracker.current,
      held: (state) => this.retryHeldBy(state),
      here: () => roomAddress(this.tracker.current.room),
      findRoom: this.session.findRoom,
      roomName: (room) => roomNameOf(this.world, room),
      collect: () => this.collectForLap(),
      collecting: () => this.collectingForLap,
      walkTo: (room) => this.walkLegTo(room),
      walking: () => this.walker.walking,
      resume: () => this.retryLap(),
      restate: (reason) => this.loops.restate(reason),
      notice: (message, decision) => this.session.notice(message, decision)
    });
    this.legFetch = new LegFetch({
      // The lap plans the leg again once the party has theirs, and this character's own is asked for then.
      collect: (leg, to) => this.collectForLeg(leg, to, () => {}),
      outfitParty: (leg, to, afresh) => this.outfitForLeg(leg, to, afresh),
      // Any trip: a shop trip begun meanwhile ending would be read as the lap reaching its stop.
      collecting: () => this.errandUnderWay(),
      hold: () => this.loops.noteErrand(),
      release: () => this.loops.noteErrandOver(),
      notice: (message, decision) => this.session.notice(message, decision)
    });
  }

  /** Out of a room that hurts the character every tick, out of a fight (`LeaveHarm`). */
  leaveHurtingRoom(state: CharacterState): void {
    this.leaveHarm.consider(state);
  }

  /** A step out of a room that hurts is on its way, which the teleport waits on. */
  get leavingHarm(): boolean {
    return this.leaveHarm.underWay;
  }

  /**
   * What is owed before the walk and the lap read this state: how far along
   * the way the player chose the character has come (`ChosenRoute`), a press kept
   * across a move, on the state that answers it, while the walk or lap still
   * running has not sent its next step; a lap's light kept the same way; then
   * what a lost connection left.
   */
  owedFirst(state: CharacterState): void {
    this.chosen.observe(state);
    this.pressOwed.settle();
    this.light.settle(state);
    this.pickUpAfterLoss(state);
  }

  /** What a walk waits on, each state: the outfit, the fare's cash, a stopped lap's next try, a waiting run's fight. */
  beforeWalkTick(state: CharacterState): void {
    this.heldCombat.onCharacter(state);
    this.partyKeys.onCharacter(state);
    this.outfit.onCharacter(state);
    this.fareCash.onCharacter(state);
    this.retry.onCharacter(state);
    this.legFetch.onCharacter();
    this.raft.onCharacter(state);
  }

  /** Whether auto-combat is paused here, where the session only moves (`CombatWhileHeld.pauses`). */
  pausesCombat(state: CharacterState, moveOnly: boolean): boolean {
    return this.heldCombat.pauses(state, moveOnly);
  }

  /** Each second: a party question about the way's stoppers lapses on a quiet wire. */
  beforeWalkClock(state: CharacterState): void {
    this.partyKeys.onClock(state);
    this.outfit.onClock(state);
    this.pressOwed.settle();
    this.light.settle(state);
  }

  /** A hand-over or a withdrawal the server echoed, for the same errands; a member leaving or joining. */
  beforeWalkBlock(block: Block): void {
    this.outfit.onBlock(block);
    this.fareCash.onBlock(block);
    this.raft.onBlock(block);
    this.partyWait.onBlock(block);
    this.aimedHold.onBlock(block, this.tracker.current);
    const leader = block.type === 'party-joined' ? block.groups['leader'] : undefined;
    if (leader !== undefined) this.stopToFollow(leader);
  }

  /**
   * Before a route or a lap: what its rooms' spells want carried, and whether
   * everyone walking it has one (`StopperOutfit.consider`). Null where the
   * walk may go; else the outfit has the character and `retry` is called
   * once it is done. `lap` is a lap's stops; null is a route, whose own copy
   * is the plan's.
   */
  private outfitFor(
    rooms: readonly RoomId[],
    lap: readonly RoomId[] | null,
    retry: () => void
  ): OutfitVerdict {
    const way = this.roomHazards.partyStoppersAlong(rooms, lap ?? []).map(stopperWant);
    return this.outfit.consider(way, this.tracker.current, lap !== null, retry);
  }

  /** The rooms a way goes through, a draw's landing rooms among them (`roomsEntered`). */
  private roomsOn(steps: readonly RouteStep[]): RoomId[] {
    return roomsEntered(steps, (room) => this.world?.byId(room)?.spell);
  }

  /** Where each of a lap's stops is; null where the realm cannot place one. */
  private lapStops(loop: Loop): RoomId[] | null {
    const stops: RoomId[] = [];
    for (const stop of loop.stops) {
      const found = this.errands.findStop(splitStop(stop));
      if (typeof found === 'string') return null;
      stops.push(roomId(found.map, found.room));
    }
    return stops;
  }

  /** A lap's stops, and its steps through them from here, as it would walk them (`legsThrough`); null unplanned. */
  private lapSteps(loop: Loop): LapSteps | null {
    const stops = this.lapStops(loop);
    const legs = stops === null ? null : this.errands.legsThrough(stops, true);
    return stops === null || legs === null
      ? null
      : { steps: legs.flatMap((leg) => leg.steps), stops };
  }

  /** A loop whose start waits, on a raft's drop or on its steps, is not started (`RaftDrop`, `LapStartPlan`). */
  private dropHeldStart(reason: string): void {
    this.raft.letGo(reason);
    this.lapPlan.letGo(reason);
  }

  /**
   * The items `steps` ask for, at an exit (`itemsDemanded`) or against a
   * room's spell (`stoppersAlong`). With `everyone`, only those each member of
   * a led party needs for itself, an `Item:` exit's (`keysAlong`) and a room
   * spell's stopper, since a key opens its door for the whole party.
   */
  private itemsUsed(steps: readonly RouteStep[], everyone: boolean): Set<number> {
    if (everyone && ledMembers(this.tracker.current).length === 0) return new Set();
    const stoppers = this.roomHazards
      .stoppersAlong(this.roomsOn(steps))
      .flatMap((stopper) => stopper.items.map((item) => item.id));
    const asked = everyone
      ? this.keysAlong(steps).map((key) => key.item.id)
      : steps.flatMap((step) => itemsDemanded(step.requirement));
    return new Set([...asked, ...stoppers]);
  }

  /** The `Item:` exits' items these steps ask of everyone walking them (`keysAlong`). */
  private keysAlong(steps: readonly RouteStep[]): WayKey[] {
    const state = this.tracker.current;
    // Nobody led, nobody to ask: the traveller is not built for a walk alone.
    if (ledMembers(state).length === 0) return [];
    const family = this.errands.travellerNow(state).family ?? null;
    return keysAlong(steps, (item) => this.world?.item(item)?.name, { family });
  }

  private get automationConfig(): AutomationConfig {
    return this.session.config();
  }

  /**
   * On connect and on leaving the realm: the escape's two clocks, its
   * unanswered move, a walk home still armed, and the promise to say once
   * that a carried journey waits to be placed.
   */
  reset(): void {
    this.hangUpKept = null;
    this.heldTrip = false;
    this.lastAskedToEscape = 0;
    this.healFirst.drop();
    this.landedAt = 0;
    this.gotOut.drop();
    this.ranThisFight = false;
    this.lastEscapeSent = 0;
    this.dreadSaid = null;
    this.escapeAwaiting = null;
    this.retreat = null;
    this.saidWaitingToBePlaced = false;
    this.autoRest.backOn('connected');
    this.keyBuying.reset();
    this.partyKeys.reset();
    this.outfit.reset();
    this.legFetch.reset();
    this.fareCash.reset();
    this.raft.reset();
    this.lapPlan.reset();
    this.pressOwed.letGo(t('session.walk.stoppedConnectionClosed'));
    this.leaveHarm.reset();
    this.returnToMember.forget();
    this.teleportAt = 0;
  }

  /**
   * A dial to a different realm: the journey owed across a loss ends in one
   * of that realm's rooms, and so did the choice to cross on the way. Said
   * out loud, like every way a journey ends. The loop is the session's to
   * put down, before this.
   */
  realmChanged(): void {
    if (this.journey !== null) {
      this.session.notice(
        t('session.walk.notResumed', {
          destination: this.journey.name,
          reason: t('session.loop.stoppedRealmChanged')
        })
      );
      this.journey = null;
    }
    // And the route stepped off, which was about that realm's rooms.
    this.round.clear();
    this.chosen.clear();
    this.leaveTheBackSteps();
  }

  /**
   * The character walked out to the menu. Before the loop and the walk are
   * stopped: a stopping walk reports `ended`, and an errand let go then would
   * walk on to a route nobody is standing in the realm to be owed.
   */
  leftTheRealm(): void {
    // A journey owed across a loss is owed to a character standing in the
    // realm; one who walked out to the menu has ended it. So is a route a
    // supply errand is shopping on behalf of.
    this.journey = null;
    this.errandOwes = null;
    this.leaveTheBackSteps();
    this.fareCash.reset();
    this.pressOwed.letGo(t('session.walk.stoppedLeftRealm'));
    this.round.clear();
    this.chosen.clear();
    /*
     * The rooms run out of belong to the fight they were run out of, and that
     * fight is over: the character has left the realm. Kept per session now
     * that the list survives a quiet tick — an entry that outlived its session
     * would forbid a corridor to the next character for its whole clock.
     */
    this.ranFrom = [];
  }

  /**
   * The socket went, whoever closed it: the route the player was walking is
   * kept. Read before the walk is stopped, because a stopped walk owes
   * nothing. See `pickUpAfterLoss`.
   */
  carryJourney(): void {
    this.journey = this.owed;
  }

  /**
   * The client is hanging up for safety, so the lap and the walk stop here
   * and nothing is carried to the next dial; the record keeps the hangup so a
   * relaunch does not dial either (2026-12-05, the user, after Cretin). Before
   * the socket goes: the close then finds nothing walking and nothing owed.
   */
  hangingUp(why: string): void {
    this.hangUpKept = { at: Date.now(), why };
    this.leftTheRealm();
    this.loops.stop(t('session.loop.stoppedHungUp'));
    this.walker.stop(t('session.walk.stoppedHungUp'));
    // Written now: with nothing running, neither stop publishes anything that would write it.
    this.writeRecord();
  }

  /** The record's writer (`CarryOver.remember`); one, set at composition, a second replaces it. */
  writeWith(write: () => void): void {
    this.writeRecord = write;
  }

  /** The hangup the client chose that no dial has ended yet, for the character's record. */
  get hungUp(): KeptHangUp | null {
    return this.hangUpKept;
  }

  /** The player's own route stopped part-way; a step back stopped by a fight is not one. */
  private get playersUnfinished(): UnfinishedRoute | null {
    return this.walker.progress.asked ? this.walker.unfinished : null;
  }

  /** What the walk push adds to the walker's progress (`WalkPush`). */
  get walkOwed(): WalkOwed {
    return {
      pickUpOwed: this.picksUp,
      routeBehind: this.steppedOff !== null,
      partyShort: this.partyKeys.shortfall
    };
  }

  /**
   * Whether the client stopped what the player set going and walks it on by
   * itself: the party's wait, a held trip, a walk back or the route it owes,
   * a route an errand, the keys or the fare goes first for, a route carried
   * over a lost connection, a lap that stopped on failed legs and is tried
   * again, one whose start waits for a raft to be dropped, a trip working a
   * room between two walks (`HostTrips.stoppable`). The transport keeps Stop
   * for it (`WalkProgress.pickUpOwed`); `stopMoving` ends each one.
   */
  get picksUp(): boolean {
    return (
      this.hostTrips.stoppable ||
      this.partyWait.holding ||
      this.heldTrip ||
      this.comeBack.active ||
      this.comeBack.owes ||
      this.errandOwes !== null ||
      this.keyBuying.holding ||
      this.partyKeys.holding ||
      this.raft.holding ||
      this.lapPlan.holding ||
      this.fareCash.busy ||
      this.journey !== null ||
      this.retry.pending
    );
  }

  /** The route the player asked for and is owed, walking or carried, for the character's record. */
  get owed(): CarriedRoute | null {
    const walking = this.walker.journey;
    // With how it was asked for: a run picked up again is still a run.
    return this.journey ?? (walking === null ? null : { ...walking, run: this.walkRun });
  }

  /** A route the record says the app was walking when it closed; one this launch carries stands. */
  owe(route: CarriedRoute): void {
    this.journey ??= route;
  }

  /**
   * Whether the walk starting now is one the player named a room for
   * (`startAsked`): the recent destinations take only those (todo 28).
   */
  get startingAskedWalk(): boolean {
    return this.startingAsked;
  }

  /**
   * A walk started, whoever started it: nothing owed from a lost connection
   * outlives it, and one that did not come through `startAsked` (a walk home
   * after an escape, an errand's leg) replaces the asked walk without ending
   * it, so its flags go with it and its arrival is not a run's.
   */
  walkStarted(): void {
    this.journey = null;
    if (this.startingAsked) {
      this.leaveTheBackSteps();
      return;
    }
    this.walkAsked = false;
    this.walkRun = false;
    this.clearFor(null);
  }

  /** The rooms this asked route must empty, fought on any odds; null lets them go. */
  private clearFor(route: Route | null): void {
    for (const mob of this.clearing) this.combat.stopFighting(mob);
    this.clearing = (route?.fights ?? []).flatMap((fight) =>
      fight.item === null ? fight.monsters : []
    );
    for (const mob of this.clearing) this.combat.alsoFight(mob);
  }

  /**
   * The walker's own redraw of the walk under way, from wherever a fight left
   * the character: for a walk the player asked for, the way they chose joined
   * again (`ChosenRoute`) and the exits walked round lent; never for a lap's
   * leg, which plans by distance, or a turn off to somewhere else (a lever).
   */
  replan(to: RoomId, kind: WalkKind, without?: WayLeftOut): Route | string {
    const asked = this.walkAsked && kind !== 'lap';
    const left = [
      ...(without === undefined ? [] : [without]),
      ...(asked ? this.round.for(to) : [])
    ];
    const plan = (room: RoomId, portalsShut?: PortalsShut): Route | string =>
      this.errands.planFromHere(room, { portalsShut }, kind, left);
    return (asked ? this.chosen.planOn(to, this.tracker.current, plan, left) : null) ?? plan(to);
  }

  /**
   * What a way's try took (the shovel broke), fetched again and the journey
   * to `to` walked after (`WalkerEvents.fetchAgain`), as the route panel's
   * collect-then-walk does. Never for a lap or an errand's walk, which plans
   * its own items, and never where the way from here no longer wants the
   * item (gmud's walk into Musty Grottos): the walk plans on from here
   * instead. The way on is cut before `stopsBefore`, where the walk was.
   * Whether the fetch started.
   */
  fetchAgain(items: readonly number[], to: RoomId, kind: WalkKind, stopsBefore?: RoomId): boolean {
    if (kind !== 'walk' && kind !== 'join') return false;
    const route = this.errands.planFromHere(to, {}, kind);
    if (typeof route === 'string') return false;
    const demanded = itemsDemandedAlong(route);
    if (!route.blocked && !items.some((item) => demanded.has(item))) return false;
    const wanted = items.flatMap((id) => {
      const name = this.world?.item(id)?.name;
      return name === undefined ? [] : [{ id, name }];
    });
    if (wanted.length !== items.length) return false;
    const way = stoppedAs(walkedWay(route), stopsBefore);
    return this.fetchThenWalk(wanted, way, false, false) === null;
  }

  /**
   * A walk ended, arrived or not. A walk home a fight cut short is armed again
   * so the character is still going somewhere (todo 03); a run that ended,
   * arrived or stopped short, or the walk home that replaced it, turns
   * auto-combat back on (todo 145); an arrival spends the choice to cross; a
   * back press gives its trail entry up. Before the modules hear it, as it was.
   */
  walkEnded(arrived: boolean): void {
    const home = this.homeward;
    this.homeward = null;
    const standing = this.tracker.current;
    const homeAgain = home !== null && !arrived && fightIsRunning(standing);
    if (homeAgain) {
      const { map, number } = standing.room;
      this.retreat = {
        room: home,
        armedAt: Date.now(),
        from: map !== null && number !== null ? roomId(map, number) : null
      };
    }
    // Arrived, the exits walked round and the way chosen are spent: see `round`, `chosen`.
    if (arrived && this.walkAsked) this.round.clear();
    if (arrived && this.walkAsked) this.chosen.clear();
    if (arrived && this.walkAsked) this.autoRest.backOn('arrived');
    if (arrived && this.walkAsked) this.combatOnAfterRun(true);
    // Stopped short, auto-combat goes back on where the run turned it off: a run
    // stopped on a spent token left Festus taking a planar storm's arcs with it
    // off (todo 145). Off before the run, it stays off. A walk home that replaced
    // the run gives it back when it ends, unless a fight armed it again.
    else if (
      this.combatHeldOff &&
      ((this.walkAsked && this.walkRun) || (home !== null && !homeAgain))
    )
      this.combatOnAfterRun(arrived);
    this.clearFor(null);
    this.walkAsked = false;
    this.walkRun = false;
    // Only a person's stop keeps the way for Play (`stopFor`): any other end may be the way failing.
    this.keptResume.forget();
    this.settleStepBack(arrived);
    this.comeBack.walkEnded(arrived, standing);
  }

  /**
   * A route the player asked for arrives with auto-combat on, walked or run
   * (the user, 2026-10-03 for run it, 2026-10-08 for any). A run stopped short
   * gives back what it turned off, the player's, a hunt's (`AutoHunt.idle`) and
   * a gear trip's alike (todo 145); a walk stopped short leaves it as it was.
   */
  combatOnAfterRun(arrived: boolean): void {
    this.combatBackOn(
      arrived ? t('automation.combat.onAfterRun') : t('automation.combat.onAfterRunEnded')
    );
  }

  /**
   * A stop or a death gives the walk home up before the walker says it ended,
   * so the run it replaced gives back its switch here (todo 145).
   */
  private dropWalkHome(): void {
    if (this.homeward !== null && this.combatHeldOff) this.combatOnAfterRun(false);
    this.homeward = null;
  }

  /** The lap is at its first stop: it fights (`LoopEvents.wantsCombat`). */
  combatOnForLap(): void {
    this.combatBackOn(t('automation.combat.onForLap'));
  }

  /**
   * The last launch closed inside a run that had turned auto-combat off: what
   * the run turned off is given back at the dial (`CarryOver.takeUp`). A run
   * carried on from the record turns it off again as it walks.
   */
  combatBackAfterLaunch(): void {
    this.combatHeldOff = true;
    this.combatBackOn(t('automation.combat.onAfterLaunch'));
  }

  /** Whether a run under way turned auto-combat off and has not given it back; on, by whoever, owes nothing. */
  get combatOffForRunNow(): boolean {
    return this.combatHeldOff && !this.session.switches.on('combat');
  }

  /** Turns auto-combat on where it is off, and says so; the run has nothing left to give back. */
  private combatBackOn(said: string): void {
    this.session.switches.backOn('combat', said);
    this.combatHeldOff = false;
  }

  /** Whether the walk in progress is one the player asked for. */
  get walkIsAsked(): boolean {
    return this.walkAsked;
  }

  /** How many escapes have landed in another room. */
  get landings(): number {
    return this.landed;
  }

  /** An escape sent whose answer has not come. See `settleEscape`. */
  get escapeUnanswered(): boolean {
    return this.escapeAwaiting !== null;
  }

  /** A `safe-haven` walk home waiting for the fight to end. See `walkHomeIfDue`. */
  get retreatArmed(): boolean {
    return this.retreat !== null;
  }

  /** An escape sent, armed or unanswered: the character is the escape's, not an errand's. */
  get escaping(): boolean {
    return this.isRetreating() || this.retreatArmed || this.escapeUnanswered;
  }

  /**
   * A player opened on this character and `safety.pvp.action` says run: the
   * pvp block's own trigger, whatever `retreat.enabled` says, under the same
   * cooldown so a blow a round is one move, and only for a character the
   * client is taking somewhere (`staysToFight`). See `Safety.onPvpBlow`.
   */
  runFromPlayer(state: CharacterState, attacker: string, windowEnds: number): void {
    // Every blow moves a held lap's end on, a second run or not (todo 78).
    this.loops.notePvpWindow(windowEnds);
    const now = Date.now();
    if (now - this.lastAskedToEscape < this.automationConfig.safety.retreat.cooldownMs) return;
    const why = t('session.safety.whyPvp', { attacker });
    if (this.staysToFight(state, why, true, now, 'pvp-run')) return;
    this.lastAskedToEscape = now;
    // The shared escape, so the exit ladder and the configured strategy are
    // honoured here exactly as at the health floor. The lap stays held until
    // the attacker's window ends (todo 78).
    this.escape(state, why, now, undefined, false, windowEnds);
  }

  /**
   * The route the player asked for, once the item errand holds what its door
   * wanted (`ItemErrand` › walk), through the one door that keeps *one
   * movement at a time*: a lap running is stopped out loud and its leg with
   * it, rather than being superseded silently by a walk it will then wait for
   * ever on. `walkRoute` is not used because being about to travel is what
   * makes the pack matter and this errand is the pack — it has just been
   * filling it.
   */
  walkAfterCollecting(route: Route, run: boolean): string | null {
    if (this.loops.progress.status === 'running') {
      this.loops.stop(t('session.loop.stoppedForRoute'));
      this.walker.stop(t('session.loop.stoppedForRoute'));
    }
    this.journey = null;
    this.errandOwes = null;
    /*
     * **Joined again from where the errand ended, never replayed.** The
     * route was drawn from the room the press was made in, and collecting
     * is itself a journey — to a counter, or round a lair — so `start`
     * would refuse the owed steps as stale and the player would watch the
     * key get bought and the way never walked. `walkPlan` is the door
     * that redraws, and this cannot use it: it would put the shopping
     * errand back in front of a route that has just been shopping.
     *
     * The way joined is the one the player chose (issue 26): planned
     * afresh, the walk after Drizzt's raft turned up the river to the
     * vortex he had chosen a way round.
     */
    const owed = route.steps.at(-1);
    if (owed === undefined) return null;
    const round = this.wayOnAfterCollecting(route, owed.to);
    if (typeof round === 'string') return round;
    // Still short of the room the press stopped before (todo 157).
    const plan = stoppedAs(round, route.stopsBefore);
    if (plan.blocked) return plan.reason ?? t('automation.walk.refusalNoRoute');
    // Said rather than passed over in silence: a lap that ended on the
    // owed room itself is a journey nobody has to walk, and *nothing
    // happened* is the one answer that leaves the player guessing.
    if (plan.steps.length === 0) return t('automation.walk.alreadyThere');
    return this.startAsked(plan, run);
  }

  /**
   * The way on to `to` after collecting for a press on `pressed`: the way the
   * player chose, joined again, or where none is held a plan from here (its
   * most direct way, `directAgain`), read as the panel's first read is
   * (`RouteOptions.first`) since this runs inside the line that ended the
   * errand (441 ms on the hosted client for the ways nobody was shown,
   * 2026-12-14).
   */
  private wayOnAfterCollecting(pressed: Route, to: RoomId): Route | string {
    const on = this.joinChosen(to);
    if (on !== null) return on;
    const drawn = this.errands.planFromHere(to, { alternatives: true, first: true }, 'walk');
    return typeof drawn === 'string' ? drawn : this.directAgain(pressed, drawn);
  }

  /**
   * The way walked on after collecting for a press on `pressed`: the most
   * direct way of the plan drawn from here where the press was on one
   * (`redrawnWay`). Where that way still wants something fetched, the plan
   * is walked and the player is told why.
   */
  private directAgain(pressed: Route, drawn: Route): Route {
    const again = redrawnWay(pressed, drawn);
    if (again.needs === undefined) return again;
    this.session.notice(
      t('session.walk.directStillNeeds', {
        itemList: again.needs.map((item) => item.name).join(', ')
      })
    );
    return drawn;
  }

  /**
   * To the room where the item is asked for (todo 806), as a leg: the
   * lap stopped out loud first, one movement at a time, unless it is the
   * lap the trip is for, which waits held (`LegFetch`). Standing there
   * already is nothing to walk rather than a refusal.
   */
  walkLegTo(room: RoomId): string | null {
    if (roomAddress(this.tracker.current.room) === room) return null;
    if (this.loops.progress.status === 'running' && !this.legFetch.busy) {
      this.loops.stop(t('session.loop.stoppedForRoute'));
      this.walker.stop(t('session.loop.stoppedForRoute'));
    }
    const plan = this.errands.planFromHere(room, {}, ERRAND_LEG.kind);
    if (typeof plan === 'string') return plan;
    if (plan.blocked) return plan.reason ?? t('automation.walk.refusalNoRoute');
    if (plan.steps.length === 0) return null;
    return this.walker.start(plan, this.tracker.current, ERRAND_LEG);
  }

  /**
   * A follower saying it cannot keep up. The loop is what would walk away
   * from them, so the loop is what stops — and `@ok` is the same follower
   * saying it can again, which resumes it. Stopping keeps the loop and its
   * place, so the resume plans afresh from wherever the character now
   * stands; the leg being walked is ended here too, because the runner
   * never touches the walker. `said` is what their wait named.
   */
  pace(who: string, ready: boolean, left: boolean, said: SaidWaitReason | null = null): void {
    this.aimedHold.said(who);
    this.partyWait.pace(who, ready, 'asked', undefined, said);
    if (!ready && left) this.partyWait.leftParty(who);
  }

  /** A member left behind asked to be walked back for (`@comeback`). See `ComeBack`. */
  walkBackFor(who: string): void {
    if (!this.inPartyToWalkBack(who)) return;
    this.remotes.leftBehind(who, this.tracker.current, false);
    this.comeBack.asked(who, this.tracker.current);
  }

  /** A member asked to be walked to where they are (`@comeback-room`); `coming` once it is. */
  walkBackTo(who: string, to: RoomId, coming: () => void): void {
    if (!this.inPartyToWalkBack(who)) return;
    this.remotes.leftBehind(who, this.tracker.current, false);
    this.comeBack.askedTo(who, to, this.tracker.current, coming);
  }

  /** Whether `who` is in this character's party to be walked back for (`Remotes.partyOf`); said when not. */
  private inPartyToWalkBack(who: string): boolean {
    if (this.remotes.partyOf(who, this.tracker.current)) return true;
    this.session.notice(t('session.comeBack.notInParty', { who }), COMEBACK);
    return false;
  }

  /** Whether only the walk acts here: a room the lap runs through, or a walk back run for a member who asked. */
  movesOnly(state: CharacterState): boolean {
    if (this.loops.runsThrough(state)) return true;
    if (!this.comeBack.runs) return false;
    // A way on that needs the room empty is fought for, and a trap is rested before, as on any walk.
    const next = nextStepHere(this.walker.remaining, state);
    return next === null || !(wantsEmptyRoom(next) || trapOn(next) !== null);
  }

  /** Before each leg of a lap: whether a supply below its minimum is walked to a shop for first. */
  shopsFirst(): boolean {
    const state = this.tracker.current;
    // A leg's own fetch already has the character (`LegFetch`), or only the walk acts here.
    if (this.legFetch.busy || this.session.moveOnly(state)) return false;
    return this.supplies.considerBeforeWalk(state) !== null;
  }

  /** The one room near here a `@where` answer with no address can be. See `describedRoom`. */
  roomDescribed(who: string, name: string, exits: readonly Direction[] | null): RoomId | null {
    return describedRoom(
      {
        world: () => this.world,
        here: () => roomAddress(this.tracker.current.room),
        nearestRoom: (want, steps) => this.errands.nearestRoom(want, steps),
        rooms: () => this.automationConfig.party.comebackRooms,
        notice: (message, decision) => this.session.notice(message, decision)
      },
      who,
      name,
      exits
    );
  }

  /** Leading, whom the party waits for on their health. See `PartyWait.onCharacter`. */
  watchParty(state: CharacterState): void {
    const { enabled, party, health } = this.automationConfig;
    const managed = enabled && party.manageParty;
    const away = enabled ? this.remotes.away : [];
    this.partyWait.onCharacter(
      state,
      enabled ? party.waitBelow : 0,
      managed ? { health, marginWhenUncapped: tuning().loop.resumeMarginWhenUncapped } : null,
      away
    );
    this.parWhileWaiting.check();
    this.aimedHold.onCharacter();
    this.comeBack.onCharacter(state);
    this.returnToMember.onCharacter(state, away);
  }

  /** The walk published: standing before a trap for a member, it wants the party list (`Holds.waitsOnMember`). */
  walkPublished(): void {
    this.parWhileWaiting.check();
  }

  /** The session is closing: nothing may walk on for a wait it held. */
  dispose(): void {
    this.partyWait.forget();
    this.healFirst.drop();
    this.parWhileWaiting.reset();
    this.heldTrip = false;
    this.aimedHold.forget();
    this.comeBack.cancel(null);
    this.returnToMember.forget();
    this.partyRemoval.forget();
    this.raft.dispose();
    this.lapPlan.dispose();
    this.retry.dispose();
  }

  /**
   * Stops what is moving for the party, saying why: a running lap, or a route
   * somebody asked for (todo 20261023-1950-01: a `@wait` during a goto went
   * unheeded). False where neither was. A walk back is already the party's
   * stop. A trip with a walk of its own is held where it stands (`heldTrip`).
   */
  private pauseMoving(why: string, decision: DecisionKind): boolean {
    if (this.comeBack.active) {
      // A walk back is already the stop, and it says nothing of this reason.
      this.session.notice(why, decision);
      return true;
    }
    // A stop of its own: a route a walk back owed is not what goes on after it.
    this.comeBack.forgetOwed();
    this.heldTrip = false;
    if (
      this.walker.walking &&
      this.walker.progress.asked &&
      this.loops.progress.status !== 'running'
    ) {
      this.walker.stop(why);
      return true;
    }
    if ((this.recoverGear.busy || this.walkingTrips.length > 0) && !this.escaping) {
      this.heldTrip = true;
      this.session.notice(why, decision);
      return true;
    }
    if (this.loops.progress.status !== 'running') return false;
    /*
     * The lap before the leg, not after: `walker.stop` reports `ended`
     * synchronously, and on a loop still *running* that is a counted
     * failure — "skipping the stop" and a fresh leg planned, for a walk
     * nothing went wrong with. Stopped first, the runner reads the
     * ending as what it is: a leg the stop ended.
     */
    this.loops.stop(why, decision);
    this.walker.stop(why);
    return true;
  }

  /**
   * Whether what the party stopped is still stopped, so going on has
   * something to pick up: a walk back counts, and so does the route it owes.
   */
  private movementStopped(): boolean {
    if (this.comeBack.active) return true;
    // A held trip stays held, whatever walk it is on, until a route the player asked for goes.
    if (this.heldTrip && !(this.walker.walking && this.walker.progress.asked)) return true;
    const movement = this.session.movement();
    if (movement.moving) {
      this.comeBack.forgetOwed();
      return false;
    }
    return this.comeBack.owes || movement.resumable;
  }

  /**
   * A walk back is starting for `who`: every trip under way is given up, each
   * saying why. A shop, bank or trainer trip comes back once the lap goes on;
   * an item hunted by a lap is kept, that lap being stopped and resumed.
   */
  private giveUpTripsFor(who: string): void {
    this.heldTrip = false;
    const why = t('session.comeBack.tripGivenUp', { who });
    for (const trip of this.walkingTrips) trip.giveUp(why);
  }

  /**
   * Whether the walk stands still for the party (`Holds.holdForParty`): the
   * trip `pauseMoving` held, never a walk back, an escape, a step out of a
   * room that hurts, or a route the player asked for.
   */
  holdsWalkForParty(): boolean {
    return (
      this.heldTrip &&
      this.partyWait.holding &&
      !this.comeBack.active &&
      !this.escaping &&
      !this.leaveHarm.underWay &&
      !this.walker.progress.asked
    );
  }

  /** Leading, whether the walk waits for the party: around a portal (`Remotes.regrouping`), or a held trip. */
  waitsForParty(state: CharacterState, next?: RouteStep): boolean {
    return this.remotes.regrouping(state, next) || this.holdsWalkForParty();
  }

  /** The player's Walk On Without the Party: behind a portal, or on a trip the party's wait holds. */
  walkOnWithoutParty(): void {
    this.remotes.releaseRegroup();
    if (!this.holdsWalkForParty()) return;
    this.heldTrip = false;
    this.partyWait.walkOn();
  }

  /**
   * Walks what the party stopped on again, `confirmed` the steps a walk back
   * made. See `PartyWait`, `ComeBack`.
   */
  private resumeMoving(who: string, confirmed: number | null): void {
    /*
     * Through `startMoving`, for its wander check. A follower's `@ok` cannot
     * answer a question, so a lap now far away is said and left stopped.
     */
    if (this.comeBack.active) return;
    /*
     * A held trip walks on by itself once the hold lets go: nothing was
     * stopped. Over during the hold, its lap is still running and walks on
     * the same way; anything else is resumed as a stop is.
     */
    if (this.heldTrip) {
      this.heldTrip = false;
      if (this.errandUnderWay()) {
        this.session.notice(t('session.loop.tripGoesOn'), 'party-wait');
        return;
      }
      if (this.loops.progress.status === 'running') {
        this.session.notice(t('automation.loops.resumed'), 'party-wait');
        return;
      }
    }
    const owed = this.comeBack.takeOwed();
    if (owed !== null) {
      this.answerResume(who, this.resumeRoute(confirmed, owed));
      return;
    }
    this.answerResume(who, this.startMoving(null, confirmed, 'party'));
  }

  /** Says what became of a resume nobody pressed. */
  private answerResume(who: string, answer: MovementStart): void {
    // Said out loud: a loop that quietly failed to walk on is the same
    // stalled evening the resume exists to prevent.
    if ('refused' in answer) this.session.notice(answer.refused);
    if ('confirm' in answer) {
      const why = t('session.move.tooFarForRemote', {
        who,
        name: answer.confirm.name,
        stepCount: answer.confirm.steps
      });
      // Every refusal is recorded; the stop's reason is restated so the activity bar stops saying the party waits.
      this.session.notice(why, 'hunt-resume-ask');
      switch (answer.confirm.kind) {
        case 'route':
          this.walker.restate(why);
          return;
        case 'loop':
          this.loops.restate(why);
          return;
        case 'back':
          return;
        default: {
          const unreached: never = answer.confirm.kind;
          return unreached;
        }
      }
    }
  }

  /**
   * The lap published. However a follower-pause ended — resumed here, resumed
   * by hand, started again — the claim is spent: `@ok` may only resume what
   * `@wait` stopped. `stop()` publishes `stopped`, so setting the flag after
   * the call survives this line.
   */
  noteLap(progress: LoopProgress): void {
    this.partyWait.noteLap(progress);
    this.retry.onLap(progress);
  }

  /**
   * On connect, beside the loop's own reset: a `@wait` from a session that
   * ended must not hold a loop nobody asked it to.
   */
  forgetFollowers(): void {
    this.partyWait.forget();
    this.parWhileWaiting.reset();
    this.heldTrip = false;
    this.aimedHold.forget();
    this.comeBack.cancel(null);
    this.partyRemoval.forget();
  }

  /**
   * Picks up what a lost connection left owed, once the character is back.
   *
   * Two things are carried across a loss and nothing else: a running or
   * stopped loop (`LoopRunner.carried`) and the route the player was walking
   * (`journey`). Everything else automated re-derives its decision from the
   * state on every line and needs nothing carried — resting, healing,
   * auto-combat, the errand from the next pack listing.
   *
   * **Back in the realm *and placed*, not merely back.** The realm prints the
   * room on the way in and the entry probe's `rm` states its coordinates a
   * round trip later, and both loop and route are planned *from* that room:
   * a route replanned before it is known is refused for want of a start, and
   * a loop would spend its bounded locate budget asking a question the entry
   * probe has already asked. So this waits for the room, which in the
   * ordinary case is one status line after `in-game`, and says once at the
   * transition what it is waiting for — the loop's chip reads `offline` the
   * while, and a card that says so is the difference between a hold and a
   * broken client.
   *
   * The route first, then the loop, because that is the order the two would
   * have had before the loss: a loop's leg supersedes a route the walker was
   * walking, silently, and picking them up the other way round would drop the
   * leg for the route instead.
   */
  private pickUpAfterLoss(state: CharacterState): void {
    const journey = this.journey;
    if (journey === null && !this.loops.carried) return;
    if (state.phase !== 'in-game') return;
    // A remembered room is where the character was, not where the server put it.
    if (!placedByServer(state.room)) {
      // Said once and not on every line: the entry probe is what asks where
      // the character is, and this is only ever waiting for the answer. And
      // only when something will in fact walk on — a stopped lap is carried
      // stopped, and a promise that it walks on is one the client cannot keep.
      const walksOn = journey !== null || this.loops.progress.status === 'running';
      if (walksOn && !this.saidWaitingToBePlaced) {
        this.saidWaitingToBePlaced = true;
        this.session.notice(t('session.reconnect.waitingToBePlaced'));
      }
      // Stock MajorMUD has no `rm`: only a room walked into places it.
      if (walksOn) this.session.stepToBePlaced();
      return;
    }
    if (journey !== null) {
      this.journey = null;
      const route = this.planAsChosen(journey);
      const refused = typeof route === 'string' ? route : this.startAsked(route, journey.run);
      if (refused !== null) {
        this.session.notice(
          t('session.walk.notResumed', { destination: journey.name, reason: refused })
        );
      } else {
        this.session.notice(t('session.walk.resumed', { destination: journey.name }));
      }
    }
    // Lets the hold go; `loops.onCharacter`, later on this same line, plans
    // the leg from the room that just placed the character.
    this.loops.noteOnline();
  }

  /**
   * The player's own journey planned again from here: the way they chose
   * joined again (`ChosenRoute`), or where none to it is held (a journey
   * carried over a restart, a way round a member's missing item), planned
   * afresh, as short of its room as it was, and held as theirs from now on.
   */
  private planAsChosen(owed: Pick<WalkBound, 'to' | 'stopsBefore'>): Route | string {
    const on = this.joinChosen(owed.to);
    if (on !== null) return on;
    const fresh = this.errands.planFromHere(owed.to, {}, 'walk', this.round.for(owed.to));
    if (typeof fresh === 'string' || fresh.blocked) return fresh;
    const way = stoppedAs(fresh, owed.stopsBefore);
    this.chosen.choose(way, this.tracker.current);
    return way;
  }

  /** The way the player chose to `to`, joined again from here (`ChosenRoute.planOn`); null where none is held. */
  private joinChosen(to: RoomId): Route | string | null {
    const left = this.round.for(to);
    const plan = (room: RoomId, portalsShut?: PortalsShut): Route | string =>
      this.errands.planFromHere(room, { portalsShut }, 'walk', left);
    return this.chosen.planOn(to, this.tracker.current, plan, left);
  }

  /**
   * Drop the rooms run out of long enough ago that the fight they were fled
   * from cannot still be the fight in progress.
   *
   * The caller has already established that nothing is fighting. That is the
   * first of the two tests and, on its own, the bug: it is momentarily true in
   * the gap a two-monster fight opens between a kill and the next swing. This
   * is the second — a room fled within `ranFromForgetMs` stays forbidden
   * through that gap, and the escape ladder picks a different exit instead of
   * the one it came out of.
   *
   * A clock rather than *the room is clear of everything that was hitting you*
   * because the client cannot see what is in the room it left: the occupant
   * list is the room the character is standing in now. The follower it is
   * guarding against is by definition in that list, not the old one.
   */
  private forgetRanFrom(now: number): void {
    this.ranFrom = stillFled(this.ranFrom, now, tuning().walk.ranFromForgetMs);
  }

  considerEscape(state: CharacterState): void {
    const safety = this.automationConfig.safety.retreat;
    if (!this.automationConfig.enabled) return;
    if (state.phase !== 'in-game') return;
    /*
     * A monster whose row says to escape it (todo 818, MegaMUD's *Flee*) is a
     * reason of its own, in a fight or out of one — the point is to be gone
     * before it starts — under the same switch and the same `goingSomewhere()`
     * rule as the others. The switch off is said, once while it stands here:
     * the fork ran whatever the switch said.
     */
    const dreaded = stanceHere(
      state.room.occupants,
      this.automationConfig.combat.mobRules,
      'escape'
    );
    if (!safety.enabled) {
      this.sayDreadRefused(dreaded);
      return;
    }
    /*
     * Out of a fight, a walk still stepping leaves that room by its own next
     * step, and an escape beside it would be a second move out of one room;
     * the row is for a character standing there — a held walk, a lap's stop.
     */
    const fighting = state.inCombat || state.combat.attackers.length > 0;
    const stepping = this.walker.walking && this.walker.holding === null;
    const dread = fighting || !stepping ? dreaded : null;
    /*
     * Nothing to run from. An escape out of combat is a wasted move that puts
     * the character in a room it did not choose.
     *
     * **The same instant is not the moment the rooms run out of stop being
     * forbidden**, which is what it used to be taken for. A fight against two
     * monsters manufactures it between a kill and the next monster's swing, so
     * the list emptied there and the next escape ran back in. `forgetRanFrom`
     * applies the second test — the clock — and keeps the entries still too
     * fresh for the fight they were fled from to be over. See `ranFrom`.
     */
    const followed = this.followedIn(state);
    if (dread === null && !fighting && !followed) {
      this.forgetRanFrom(Date.now());
      this.escapeRefusalSaid = null;
      this.ranThisFight = false;
      this.healFirst.drop();
      return;
    }

    const now = Date.now();
    const afterRun = this.session.hangUpAfterRun(state);
    // The fight run from walked in too, so the character is still going somewhere.
    if (followed) this.ranThisFight = true;
    /*
     * Something is swinging in the room the last run landed in, or a monster
     * walked in behind it (`gotOut`), which is run from before it swings.
     */
    const landedSince =
      this.landedAt > 0 &&
      this.landedAt >= this.lastAskedToEscape &&
      (state.combat.attackers.length > 0 || followed);
    if (now - this.lastAskedToEscape < safety.cooldownMs && !landedSince) return;
    /*
     * And not while the escape already chosen is waiting for its answer.
     *
     * `escapeAwaiting` is armed at the **enqueue**, so this covers the gap
     * between proposing a way out and the byte leaving — which is as long as
     * the queue is busy, and the queue is busiest in exactly the seconds a
     * character is in trouble. Without it, a cooldown that elapses inside that
     * gap asks the same question again: the command coalesces to one, but
     * *Running s: health at 10%* is printed twice for one escape, and a count
     * of escapes read off the console is wrong. `settleEscape` clears this on
     * the room, on a refusal and on the deadline, so nothing here can deadlock.
     */
    if (this.escapeAwaiting !== null) return;
    /*
     * And not across an outstanding move, which the escape only started having
     * to care about when it became one.
     *
     * `Walker.start` refuses on this fact, `LoopRunner.advance` waits on it and
     * `walkHomeIfDue` waits on it: a route planned while a move is unanswered
     * has that move as its first step and sends it twice. The escape has the
     * same problem in one command — `wayOut` reads `state.room`, and with a
     * step in flight that is the room the character is *leaving*, so the exit
     * it picks is an exit of somewhere else. `cooldownMs` floors at 1,000ms and
     * this realm's movement round measured 1,239ms, so the second attempt lands
     * inside the first's answer by default rather than in a corner.
     *
     * Waited on, not counted: `lastAskedToEscape` is not armed here, so the
     * next status line — which is what the answer arrives with — asks again.
     */
    if (this.tracker.pendingMoves > 0) return;
    /*
     * At or below the teleport's floor the teleport goes, not another run: it
     * never crosses a run still unanswered, so a run sent first each time a
     * monster followed kept it back. A hordeling followed Rayzor through four
     * runs at 73 of 195, under a floor of 40%, and killed him (MajorBBS,
     * 2027-01-01 20:41:22). Where the teleport cannot go, the run does.
     */
    if (this.session.teleport().insteadOfRun(state)) {
      this.healFirst.drop();
      return;
    }

    const fraction = healthFraction(state);
    const hurt = fraction !== null && fraction <= safety.belowHealth;
    const outnumbered =
      safety.whenOutnumbered > 0 && state.combat.attackers.length >= safety.whenOutnumbered;
    /*
     * MegaMUD's `ManaRun%`: a caster with an empty pool is losing whatever the
     * health bar says. A null maximum — a class with no pool, or a sheet not
     * yet read — is never a low one, the rule every threshold here follows.
     */
    const manaShare = manaFraction(state);
    const manaFloor = manaRunFloor(safety);
    const drained = manaFloor > 0 && manaShare !== null && manaShare <= manaFloor;
    if (!hurt) this.healFirst.drop();
    if (!hurt && !outnumbered && !drained && dread === null) return;

    const why = hurt
      ? t('session.safety.whyHealth', { percent: percentText(fraction ?? 0) })
      : drained
        ? t('session.safety.whyMana', { percent: percentText(manaShare ?? 0) })
        : outnumbered || dread === null
          ? t('session.safety.whyAttackers', { count: state.combat.attackers.length })
          : t('session.safety.whyDreaded', { mob: dread });
    if (this.staysToFight(state, why, fighting, now, RUN)) {
      this.healFirst.drop();
      return;
    }
    // One heal before a run for health alone; the run, or the hang-up, decides on what it leaves.
    const healOnly = hurt && !outnumbered && !drained && dread === null;
    if (healOnly && this.heldForHeal(state, why, now, afterRun !== 'caught')) return;
    // The run went first and got out; caught again, the hang-up is next (todo 21).
    if (afterRun === 'caught') return;

    this.lastAskedToEscape = now;
    this.escape(state, why, now, undefined, hurt);
    this.healFirst.drop();
  }

  /** Whether a monster that may attack on its own walked in behind the last run (`gotOut`). */
  followedIn(state: CharacterState): boolean {
    const { mobRules } = this.automationConfig.combat;
    if (this.gotOut.read(state, mobRules) !== 'followed') return false;
    const standing = standingOf(state);
    return state.room.occupants.some(
      (who) => who.kind !== 'player' && attacksFirst(who, standing, mobRules) !== false
    );
  }

  /** The hang-up waits on the heal a run for health waits on (`HealFirst`). */
  healingFirst(): boolean {
    return this.healFirst.holding(Date.now());
  }

  /**
   * Whether the run waits on the heal, said and traced once a hold where a run
   * would follow; a heal unanswered in its time is said as the run goes.
   */
  private heldForHeal(state: CharacterState, why: string, now: number, runs: boolean): boolean {
    const hold: HealHold = this.healFirst.holds(state, now);
    if (hold === 'began' && runs) {
      const percent = percentText(this.automationConfig.safety.retreat.belowHealth);
      const refused = t('session.safety.healFirst', { why, percent });
      this.session.notice(refused, RUN);
      this.session.decided({ at: now, action: 'retreat', because: why, acted: false, refused });
    }
    if (hold === 'lapsed') {
      const seconds = tuning().session.healFirstMs / 1000;
      this.session.notice(t('session.safety.healFirstLapsed', { why, seconds }), RUN);
    }
    return hold === 'began' || hold === 'held';
  }

  /**
   * Whether this character stays where it is rather than run, said once a
   * fight and traced. Every run asks it: for health, mana, company, an
   * `escape` row and a player's blow alike (the user, 2026-10-03: no running
   * of any sort while movement is stopped).
   */
  private staysToFight(
    state: CharacterState,
    why: string,
    fighting: boolean,
    now: number,
    decision: DecisionKind
  ): boolean {
    const held = this.inPlace(state);
    if (held === null) return false;
    const reason = reasonFor(held);
    if (held.kind === 'following') {
      const { leader } = held;
      const notice = (then: string) => t('session.safety.escapeFollowing', { why, leader, then });
      this.stayPut(FOLLOWING, why, fighting, now, notice, reason, decision);
    } else {
      const notice = (then: string) => t('session.safety.escapeStaying', { why, then });
      this.stayPut(STAYING, why, fighting, now, notice, reason, decision);
    }
    return true;
  }

  /**
   * Why the client moves this character nowhere on its own, or null where it
   * may: no run or step out to rest (`RestAway`). The teleport does not ask (`FleeGoto`).
   */
  stayingReason(state: CharacterState): string | null {
    const held = this.inPlace(state);
    return held === null ? null : reasonFor(held);
  }

  private inPlace(state: CharacterState): InPlace | null {
    /*
     * **A follower leaves moving to its leader**: a member that walks out
     * alone leaves the party and is no longer beside it when the leader moves
     * on, so whoever `party.following` names decides, lap or no lap. Checked
     * before `goingSomewhere()` because a follower may have a lap of its own.
     */
    if (state.party.following !== null) return { kind: 'following', leader: state.party.following };
    // A room that hurts every tick kills a character left in it (todo 20261103-0140-01).
    if (this.roomHazards.hurtsHere(state) !== null) return null;
    // Nor does one afraid under blows, which nothing it sends answers (the user, 2026-12-28).
    if (state.afflictions.afraid === 'yes' && state.combat.attackers.length > 0) return null;
    /*
     * **Only a character the client is taking somewhere moves** (todo 03): a
     * route that has arrived is where the player wanted to be.
     * `mudengine-automation` › *Running away is a direction*.
     */
    return this.goingSomewhere() ? null : { kind: 'stopped' };
  }

  /** The monsters swinging at the character as it runs for its health (`src/shared/fled.ts`). */
  private noteFled(state: CharacterState): void {
    // Under the realm's row, so the next spawn is known whatever word it wears.
    const fled = state.combat.attackers.flatMap((name) => {
      const who = mobListed(state.room.occupants, name);
      return who === undefined ? [] : [rowName(who)];
    });
    if (fled.length === 0) return;
    const { level } = state.progress;
    const forgetMs = fledForgetMs(this.automationConfig.combat.fledForgetMinutes);
    this.session.keepFled(withFled(this.session.fled(), fled, level, Date.now(), forgetMs));
    const { map, number } = state.room;
    // And the room itself, kept out of for a while by routes and the survey (todo 73).
    if (map !== null && number !== null) this.errands.shun(roomId(map, number));
  }

  /**
   * An escape refused because the character stays where it is, said once a
   * fight and traced under `marker`.
   */
  private stayPut(
    marker: string,
    why: string,
    fighting: boolean,
    now: number,
    notice: (then: string) => string,
    refused: string,
    decision: DecisionKind
  ): void {
    if (this.escapeRefusalSaid === marker) return;
    this.escapeRefusalSaid = marker;
    /*
     * What happens instead, which out of a fight is not *standing and
     * fighting*: only an `escape` row's monster brings this here out of one,
     * and nothing is opened beside it (todo 818, on review).
     */
    const standing = this.combat.willFight;
    this.session.notice(
      notice(
        !fighting
          ? t('session.safety.escapeNotOpening')
          : standing
            ? t('session.safety.escapeStanding')
            : t('session.safety.escapeNotFighting')
      ),
      decision
    );
    this.session.decided({ at: now, action: 'retreat', because: why, acted: false, refused });
  }

  /**
   * An `escape` row's monster standing here with the retreat switched off:
   * said and traced once while it stays, and forgotten when it goes.
   */
  private sayDreadRefused(dreaded: string | null): void {
    const key = dreaded === null ? null : dreaded.toLowerCase();
    if (key === this.dreadSaid) return;
    this.dreadSaid = key;
    if (dreaded === null) return;
    const why = t('session.safety.whyDreaded', { mob: dreaded });
    const reason = t('session.safety.retreatOffReason');
    this.session.notice(t('session.safety.escapeSwitchedOff', { why, reason }), RUN);
    this.session.decided({
      at: Date.now(),
      action: 'retreat',
      because: why,
      acted: false,
      refused: reason
    });
  }

  /**
   * Whether the client is taking this character anywhere: a walk under way or
   * held, a running lap or one a follower's `@wait` paused, a walk to the safe
   * room armed, an errand or quest run whose leg a fight has ended (each
   * walks on once the fight is over), or an extension scripting the character
   * (2026-10-02: one stood in a fight at login before its first step and was
   * killed with the run set at 30%).
   */
  goingSomewhere(): boolean {
    return (
      this.ranThisFight ||
      this.session.driven() ||
      this.session.movement().moving ||
      this.partyWait.holding ||
      this.retreat !== null ||
      this.errandUnderWay()
    );
  }

  /**
   * What is stopped is the party's stop (`PartyWait`) or a walk back
   * (`ComeBack`), and walks on by itself once the party is ready.
   */
  partyHolds(): boolean {
    return this.partyWait.holding || this.comeBack.active;
  }

  /**
   * An errand or a quest run has the character, in any phase: one waiting on
   * a listing or a level stands still and walks nowhere, and is still under
   * way. Read here, by `holdsTrips` and by `pauseMoving`.
   */
  errandUnderWay(): boolean {
    return this.recoverGear.busy || this.trips.some((trip) => trip.busy());
  }

  /**
   * Every trip but the gear recovery, with how a walk back gives it up
   * (`giveUpTripsFor`). The recovery is never given up: walked off, the gear
   * stays on the floor where the character died, so a walk back waits for it.
   */
  private get trips(): readonly Trip[] {
    this.tripRows ??= [
      { busy: () => this.supplies.current !== null, giveUp: (why) => this.supplies.abandon(why) },
      {
        busy: () => this.trainLevel.busy,
        giveUp: (why) => this.trainLevel.abandon(t('automation.train.abandoned', { why }))
      },
      {
        busy: () => this.outgrown.busy,
        giveUp: (why) => this.outgrown.abandon(t('automation.outgrown.abandoned', { why }))
      },
      { busy: () => this.hostTrips.busy, giveUp: (why) => this.hostTrips.giveUp(why) },
      { busy: () => this.areaSearch.busy, giveUp: (why) => this.areaSearch.stop(why) },
      {
        busy: () => this.itemErrand.running,
        giveUp: (why) => this.itemErrand.abandon(why),
        byLap: () => this.itemErrand.byLap
      },
      { busy: () => this.questRunner.running, giveUp: (why) => this.questRunner.abandon(why) },
      {
        busy: () => this.outfit.busy,
        giveUp: (why) => {
          this.outfit.abandon(why);
          // Nothing else walks on the route it was getting them ready for.
          this.dropOwed(why);
        }
      },
      { busy: () => this.fareCash.busy, giveUp: (why) => this.fareCash.giveUp(why) }
    ];
    return this.tripRows;
  }

  /** The trips under way by a walk of their own, not a lap. */
  private get walkingTrips(): readonly Trip[] {
    return this.trips.filter((trip) => trip.busy() && trip.byLap?.() !== true);
  }

  /**
   * What holds a hunt or an extension's next trip: an errand under way, or a
   * death the gear recovery has not decided on yet. Not `goingSomewhere`: an
   * undecided death walks nowhere, and a stopped character stays put.
   */
  holdsTrips(): boolean {
    return this.errandUnderWay() || this.recoverGear.deciding(this.tracker.current);
  }

  /** Nothing is taking this character anywhere and it follows no one (`goingSomewhere`, `inPlace`). */
  standingStill(): boolean {
    const state = this.tracker.current;
    return (
      state !== null &&
      state.party.following === null &&
      !this.goingSomewhere() &&
      !this.recoverGear.deciding(state)
    );
  }

  /**
   * Which way out, and how well the client knows it.
   *
   * Five rungs, tried in order, every one of them a **direction** — there is no
   * command for running away on this server family, and the eleven refusals
   * that settled that are written up in `NOT_COMMANDS` (`shared/commands.ts`).
   * The ladder is not configurable because each rung is strictly better than
   * the one under it and nobody would knowingly choose a worse one; what *is*
   * configurable is how far to go afterwards (`RetreatConfig.strategy`).
   *
   * 0. **`unfollowed`** — an exit into a room in no monster's group
   *    (`WorldRoom.noFollow`, format 58). The server moves a monster only into
   *    a room of its own group, so no grouped monster follows, whichever way
   *    the character came: from the fortress's hallway 15/1073 that is the
   *    Main Gate west, though the way back was east. Not taken from such a
   *    room: what fights there is in no listed group, so its group is unknown.
   * 1. **`retrace`** — the opposite of the last confirmed move, when the
   *    character still stands where it landed. The only rung that names a room
   *    this character was *alive* in moments ago.
   * 2. **`doubles-back`** — an exit of this room that the realm data says leads
   *    to a room further back along the trail. The same claim one link looser,
   *    and it is what answers a retreat that has already run once: after one
   *    escape the newest step no longer ends here, so rung 1 goes quiet exactly
   *    when a second escape is needed.
   * 3. **`known`** — an exit the realm can place. Somewhere, rather than
   *    somewhere the character has been.
   * 4. **`printed`** — an exit the server listed in the room block and the
   *    realm cannot place. The weakest, and still an exit that certainly
   *    exists, because the server printed it thirty seconds ago.
   *
   * Null is a real refusal and is reported as one: a room that named no compass
   * exit at all, with nothing behind it on the trail. Sending a guess there is
   * how the word `flee` survived four phases — an escape that fails silently is
   * indistinguishable from one that was never configured.
   *
   * **Doors and requirements sort, they do not disqualify.** A `closed gate` is
   * one refusal away from being an exit and every rung below is somewhere the
   * character has never been, so a plain exit is preferred within each rung and
   * a noted one is still taken over nothing. Rung 1 ignores the sort:
   * the character came through that passage, whatever the realm says it wants.
   *
   * **An exit the room lists as closed is taken only when no other is left**,
   * the way back included: opening it costs a command the fight goes on through
   * (Yang, 2026-12-17: `closed door east, west`, run east, killed at the door;
   * the user, 2026-12-24).
   */
  private wayOut(state: CharacterState, tried: ReadonlySet<Direction>): WayOut | null {
    const shut = state.room.exits.flatMap(({ direction, note }) => {
      const way = shutBarrier(note) === null ? null : asDirection(direction);
      return way === null ? [] : [way];
    });
    const open = shut.length === 0 ? null : this.wayOutBut(state, new Set([...tried, ...shut]));
    return open ?? this.wayOutBut(state, tried);
  }

  /** `wayOut`'s ladder over every exit but the `tried` ones. */
  private wayOutBut(state: CharacterState, tried: ReadonlySet<Direction>): WayOut | null {
    const here =
      state.room.map !== null && state.room.number !== null
        ? roomId(state.room.map, state.room.number)
        : null;

    /*
     * Every compass exit this room has, plainest first. A text exit
     * (`go manhole`) is deliberately absent: it is not one word, the server
     * answers an unrunnable one by saying it **out loud in the room**, and an
     * escape is the worst moment to announce anything. A direction the server
     * has already refused from this room (`tried`) is not an exit either.
     */
    const exits = state.room.exits
      .flatMap((exit) => {
        const direction = asDirection(exit.direction);
        return direction === null || tried.has(direction) ? [] : [{ ...exit, direction }];
      })
      .sort((a, b) => Number(encumbered(a)) - Number(encumbered(b)));

    /** A room this character has just run out of is not a way out of anywhere. */
    const forbidden = new Set(this.ranFrom.map((entry) => entry.room));

    const placed = (exit: (typeof exits)[number]): RoomId | null =>
      exit.targetMap !== null && exit.targetRoom !== null
        ? roomId(exit.targetMap, exit.targetRoom)
        : null;

    /*
     * The rungs other than the retrace, over the exits that do not lead back
     * into something this character has already run out of. A `printed` exit
     * whose destination is unknown cannot be excluded, since nothing says where
     * it goes, which is the limit of the weakest rung.
     */
    const away = exits.filter((exit) => {
      const to = placed(exit);
      return to === null || !forbidden.has(to);
    });

    const standsUnfollowed = here !== null && this.world?.byId(here)?.noFollow === true;
    for (const exit of standsUnfollowed ? [] : away) {
      const to = placed(exit);
      const room = to === null ? undefined : this.world?.byId(to);
      if (room?.noFollow === true) {
        return { direction: exit.direction, how: 'unfollowed', room: room.name };
      }
    }

    if (here !== null) {
      const back = this.tracker.wayBackFrom(here);
      if (back !== null && !forbidden.has(back.from) && !tried.has(OPPOSITE[back.direction])) {
        const way = OPPOSITE[back.direction];
        /*
         * Answered by *any* source that knows this room has that exit — the
         * printed list, or the realm's own row, which is what carries a
         * `Hidden/Searchable` passage the server never prints. Both silent is
         * only a refusal when there is something to be silent about: a dark
         * room prints no exits and places nothing, and there the way the
         * character came in is the single thing it does know.
         */
        const printed = exits.some((exit) => exit.direction === way);
        /*
         * The realm's row answers only for a compass exit. A `Text:` edge in
         * that direction is walked by its own words (`go manhole`), not by the
         * direction — Dark Alley 1/383 is `d>1/598 [Text: go manhole]`, and
         * `d` from it is *There is no exit in that direction!* — so the rung
         * would spend an emergency command to be refused and fall through a
         * third of a second later (todo 105). The escape never types a text
         * exit (see `exits` above); the rungs below pick a printed one.
         */
        const known =
          this.world
            ?.byId(here)
            ?.exits.some((exit) => exit.direction === way && exit.requirement?.kind !== 'text') ??
          false;
        const saidNothing = state.room.exits.length === 0 && this.world?.byId(here) === undefined;
        if (printed || known || saidNothing) return { direction: way, how: 'retrace' };
      }
    }

    /*
     * Everywhere the trail has been, minus where the character is standing. A
     * step contributes both ends: the room it left *and* the room it reached,
     * because a trail two steps old ends somewhere worth going back to just as
     * much as it starts there.
     */
    const behind = new Set<RoomId>();
    /*
     * The tail of it, not the whole thing: the trail is the back button's
     * history and runs to `walk.trailSteps` rooms, and a rung that prefers
     * *somewhere this character has already stood* means nothing when that is
     * everywhere it has been all evening. `recentSteps` is the escape's own
     * figure and always was; only the list under it grew.
     */
    for (const step of this.tracker.trail.slice(-tuning().walk.recentSteps)) {
      behind.add(step.from);
      behind.add(step.to);
    }
    if (here !== null) behind.delete(here);
    // Every room run out of is on the trail by construction — the escape's own
    // move put it there — so it has to come back out of the set the same way.
    for (const room of forbidden) behind.delete(room);

    const doublesBack = away.find((exit) => {
      const to = placed(exit);
      return to !== null && behind.has(to);
    });
    if (doublesBack !== undefined) return { direction: doublesBack.direction, how: 'doubles-back' };

    const known = away.find((exit) => placed(exit) !== null);
    if (known !== undefined) return { direction: known.direction, how: 'known' };

    const printed = away[0];
    return printed === undefined ? null : { direction: printed.direction, how: 'printed' };
  }

  /**
   * The escape itself, shared by everything that triggers one — the health and
   * outnumbered thresholds above, and a player opening on this character
   * (`Safety.onPvpBlow`). One path, so the configured strategy cannot be
   * honoured by one trigger and silently skipped by another.
   *
   * **It sends a direction or it sends nothing.** `wayOut` above picks which
   * and says how confident it is; `safe-haven` then arms the walk home, which
   * `walkHomeIfDue` takes up once the fight is over and the character is
   * placed — the walker refuses to walk into a fight, so a route can never be
   * the escape itself.
   */
  private escape(
    state: CharacterState,
    why: string,
    now: number,
    tried: ReadonlySet<Direction> = new Set(),
    /** A run for health: what is swinging is kept off at this level, once a way out goes. */
    forHealth = false,
    /** A run from a player: when the PvP window ends, so the lap waits it out. 0 is none. */
    holdUntil = 0
  ): void {
    const safety = this.automationConfig.safety.retreat;
    const decision: DecisionKind = holdUntil > 0 ? 'pvp-run' : RUN;
    const here =
      state.room.map !== null && state.room.number !== null
        ? roomId(state.room.map, state.room.number)
        : null;

    const traps = deadlyTraps(
      here === null ? undefined : this.world?.byId(here),
      state.vitals.hp,
      this.automationConfig.health.restBeforeTraps
    );
    const out = this.wayOut(state, new Set([...tried, ...traps.map((trap) => trap.direction)]));
    if (out === null) {
      this.escapeAwaiting = null;
      /*
       * Nothing to send, so nothing is sent, and it says so. This is the whole
       * lesson of the word this replaced: for seventy seconds the client
       * reported *Fleeing: health at 50%* eleven times while sending a command
       * that did nothing, and the notice read exactly as it would have if the
       * escape were working. A refusal is a decision and a decision nobody can
       * read did not happen.
       *
       * **And it says what is true** (todo 00). A room that printed exits
       * every one of which leads back into a room just run from did name an
       * exit — the client refused it — and *standing and fighting* is only
       * true where auto-combat will swing.
       */
      const blocked = state.room.exits.flatMap((exit) => {
        const direction = asDirection(exit.direction);
        return direction === null || tried.has(direction) ? [] : [DIRECTION_NAME[direction]];
      });
      const fighting = this.combat.willFight;
      const then = fighting
        ? t('session.safety.escapeStanding')
        : t('session.safety.escapeNotFighting');
      // Another exit may only lead back; the trap is the one a heal will open.
      const trap = traps.find(({ direction }) => !tried.has(direction));
      const at = here ?? state.room.name;
      const said = `${at}|${blocked.join(',')}|${fighting}|${trap?.direction ?? ''}`;
      if (said === this.escapeRefusalSaid) return;
      this.escapeRefusalSaid = said;
      const directions = blocked.join(', ');
      const trapped =
        trap === undefined
          ? null
          : { direction: trap.direction, damage: trap.damage, hp: state.vitals.hp ?? 0 };
      this.session.notice(
        trapped !== null
          ? t('session.safety.escapeTrapped', { why, then, ...trapped })
          : blocked.length === 0
            ? t('session.safety.escapeNoExit', { why, then })
            : blocked.length === 1
              ? t('session.safety.escapeOnlyBack.one', { why, directions, then })
              : t('session.safety.escapeOnlyBack.many', { why, directions, then }),
        decision
      );
      this.session.decided({
        at: now,
        action: 'retreat',
        because: why,
        acted: false,
        refused:
          trapped !== null
            ? t('session.safety.escapeTrappedReason', trapped)
            : blocked.length === 0
              ? t('session.safety.escapeNoExitReason')
              : t('session.safety.escapeOnlyBackReason')
      });
      return;
    }
    this.escapeRefusalSaid = null;
    // Not a run for mana, numbers or a row: those are not the monster's doing.
    if (forHealth) this.noteFled(state);
    this.leaving(here, now, holdUntil);
    if (safety.strategy === 'safe-haven' && safety.safeHavenRoom.length > 0) {
      this.retreat = { room: safety.safeHavenRoom, armedAt: now, from: here };
    }

    this.session.notice(escapeNotice(out, why), decision);
    /*
     * **Recorded on the outcome, not the send.** `acted: true` used to be
     * written here, at the moment the byte left — so `The door is closed!`
     * answering it was an escape the trace called successful, the character
     * rested in the lair it believed it had left, and three wererats found
     * it at 2% (todo 06). `settleEscape` writes the decision when the room
     * changes, or when the server refuses, or when nothing answers in time.
     */
    this.escapeAwaiting = {
      direction: out.direction,
      how: out.how,
      why,
      deadline: now + tuning().session.retreatPatienceMs,
      opened: 0,
      tried: new Set([...tried, out.direction])
    };
    this.queue.enqueue({
      command: out.direction,
      priority: 'emergency',
      coalesceKey: 'escape',
      reason: t('session.safety.escapeReason', { why }),
      decision
    });
  }

  /**
   * The realm's teleport is on its way (`FleeGoto`): the fight is broken off
   * as for a walked escape, on the sent clock alone, until the realm answers.
   */
  teleportSent(now: number): void {
    this.lastEscapeSent = now;
    this.teleportAt = now;
  }

  /**
   * The realm refused it (a player's `sys`, in ~90ms): the sent clock this
   * teleport started is released at once, so the heal, the potion and the
   * swing back are not stood down for a move that is not happening. A clock a
   * walked escape has restarted since is that escape's, and is kept.
   */
  teleportRefused(sentAt: number): void {
    if (this.lastEscapeSent === sentAt) this.lastEscapeSent = 0;
    if (this.teleportAt === sentAt) this.teleportAt = 0;
  }

  /**
   * It landed: the room left is fled and the loop and route are held, by the
   * walked escape's own bookkeeping. No safe-haven walk: the landing is one.
   * The realm drops the party of a leader who teleports and prints no leave
   * line (MajorBBS, 2026-12-11), so each member `led` is owed back as one left
   * behind is, and walked back for however far (`ReturnToMember`).
   */
  teleportLanded(from: CharacterState['room'], now: number, led: readonly string[]): void {
    this.teleportAt = 0;
    this.leaving(roomAddress(from), now, 0, this.automationConfig.safety.fleeGoto.resume);
    for (const who of led) this.remotes.leftBehind(who, this.tracker.current, true);
    this.returnToMember.teleportedFrom(led);
  }

  /**
   * What every way out of a fight does, walked or teleported: remembers the
   * room left, starts the sent clock everything that keeps a character alive
   * stands down on, and holds the loop and the route.
   */
  private leaving(here: RoomId | null, now: number, holdUntil = 0, toLimits = false): void {
    /*
     * The room being run out of, so nothing walks back into it while the fight
     * that emptied it is still going. See `ranFrom`.
     */
    if (here !== null) {
      const already = this.ranFrom.find((entry) => entry.room === here);
      // Running out of the same room twice re-arms its clock rather than
      // adding a second entry: what matters is how long ago it was last fled.
      if (already !== undefined) already.at = now;
      else {
        this.ranFrom.push({ room: here, at: now });
        if (this.ranFrom.length > tuning().walk.recentSteps) this.ranFrom.shift();
      }
    }
    /*
     * And *now* a move is in flight, which is a different fact from having
     * asked. Everything that keeps a character alive stands down on this one.
     */
    this.lastEscapeSent = now;

    /*
     * **And the loop is held, whichever way out was taken — held, not ended.**
     *
     * The lap must not walk on immediately: it plans its next leg from wherever
     * the character landed, and the room it ran out of is one room away.
     * Measured (`logs/2026-09-02_09-58-25_festus.mudcap.jsonl`): an escape sent
     * `e`, and two seconds after `*Combat Off*` the loop sent `w` — back into
     * the room with the cave worm in it. Three times, 51 HP down to 15, and
     * what ended it was the player typing a direction by hand. Nothing rests
     * while a loop is marching (`mayRest`), so those two seconds were also the
     * whole window in which the character could have sat down, and it never
     * did.
     *
     * That was first answered by **stopping** the loop, and stopping it was
     * wrong: a lap runs until the player stops it, the character dies, or its
     * stops fail wholesale, and running away is none of those. Observed on
     * festus, 2026-09-02 — the escape was right, the rest that followed was
     * right, and then the lap simply never came back, so an unattended
     * character stood in a corridor at full health. `LoopRunner.noteEscaped`
     * holds it instead: out of combat, back above `restTo`, and
     * `tuning.loop.escapeSettleMs` past the escape, and then it walks on. The
     * hold is also what lets `Recovery` sit the character down where it landed
     * — `mayRest` allows a held loop and refuses a marching one.
     *
     * `walkHomeIfDue` no longer stops it either: the same hold covers the haven
     * walk, and the runner waits for that walk to finish (`walking()`) before
     * it plans anything of its own.
     */
    this.loops.noteEscaped(holdUntil, manaRunFloor(this.automationConfig.safety.retreat), toLimits);
    /*
     * And the same for a route the player asked for, which now survives the
     * fight it ran from (`Holds.holdForFight`) and would otherwise plan its
     * way onward from where the escape landed — whose shortest path very often
     * begins with the reverse of the move that just got away. The lap's own
     * measurement, applied to the other walk that can outlive a fight.
     */
    this.walker.noteEscaped();
  }

  /**
   * Whether a block is a hold's own sentence: one fixed in the server's code
   * (`user-held`), or a realm onset the realm does not say is harmless. A
   * spell the realm cannot judge counts as a hold, as `Holds.noteOnset` has it.
   */
  private holdSentence(block: Block): boolean {
    if (block.type === 'user-held') return true;
    if (block.type !== 'spell-onset') return false;
    return this.errands.spellsHold(splitSpells(block.groups['spells'])) !== false;
  }

  /**
   * What the server said back to the escape, read against the block that
   * just applied — the postcondition `escape` arms.
   *
   * Six answers. A hold's sentence refuses the run whole (yang, 2026-11-18:
   * `You can't seem to move anywhere!` unread kept the teleport waiting). A
   * room that is not the one the move was sent from is the escape landing, and the decision is recorded `acted: true` only now. A
   * death is a teleport and not an escape. `direction-failed` naming a
   * barrier is a shut door, and `movement.openDoors` opens it — `open
   * <direction>` then the direction again, both in the `emergency` band,
   * bounded by `openTries`; the walker's own rung, without its bash, which
   * spends rounds the character does not have. Any other refusal drops to the
   * next rung of the ladder **now**, not after `cooldownMs`: a refusal is new
   * information and the ladder is already ranked. `command-refused` (mortally
   * wounded) refuses everything, and the deadline covers an answer that never
   * came. Every branch writes the decision it took.
   */
  settleEscape(block: Block, before: CharacterState['room']): void {
    const waiting = this.escapeAwaiting;
    if (waiting === null) return;
    const now = Date.now();
    const state = this.tracker.current;
    const decision = `${waiting.why} — ${waiting.direction} (${waiting.how})`;
    const settle = (acted: boolean, refused?: string): void => {
      this.escapeAwaiting = null;
      this.session.decided({
        at: now,
        action: 'retreat',
        because: decision,
        acted,
        ...(refused === undefined ? {} : { refused })
      });
    };

    if (block.type === 'user-dies') {
      settle(false, t('session.safety.escapeKilled'));
      return;
    }
    if (landed(state.room, before)) {
      this.gotOut.land(state, this.automationConfig.combat.mobRules);
      this.landedAt = now;
      this.landed += 1;
      this.ranThisFight = true;
      settle(true);
      return;
    }
    if (block.type === 'direction-failed') {
      const barrier = block.groups['barrier'];
      const doors = this.automationConfig.movement;
      if (barrier !== undefined && doors.openDoors && waiting.opened < doors.openTries) {
        waiting.opened += 1;
        waiting.deadline = now + tuning().session.retreatPatienceMs;
        this.lastEscapeSent = now;
        this.session.notice(
          t('session.safety.escapeOpening', { barrier, direction: waiting.direction }),
          DOOR
        );
        this.queue.enqueue({
          command: `open ${waiting.direction}`,
          priority: 'emergency',
          coalesceKey: 'escape:open',
          reason: t('session.safety.escapeReason', { why: waiting.why }),
          decision: DOOR
        });
        this.queue.enqueue({
          command: waiting.direction,
          priority: 'emergency',
          coalesceKey: 'escape',
          reason: t('session.safety.escapeReason', { why: waiting.why }),
          decision: DOOR
        });
        return;
      }
      const tried = waiting.tried;
      settle(false, block.text);
      // The next rung, now: the refusal is the new information the ladder was
      // waiting for, and `cooldownMs` exists to stop a spam of moves, not this.
      this.escape(state, waiting.why, now, tried);
      return;
    }
    if (block.type === 'command-refused' || block.type === 'afraid-refused') {
      settle(false, block.text);
      return;
    }
    // A hold's sentence refuses every direction, so no rung is tried and the
    // teleport (`FleeGoto`) is not kept waiting for the deadline.
    if (this.holdSentence(block)) {
      settle(false, block.text);
      return;
    }
    if (now > waiting.deadline) settle(false, t('session.safety.escapeUnanswered'));
  }

  /**
   * The second half of `safe-haven`: once out of combat and placed, walk home.
   *
   * Armed by the escape and spent once. The walker plans from wherever the
   * character actually landed rather than from where the escape aimed it — one
   * move can be refused, and a route planned from a room the character is not
   * in is a route into a wall. The loop is already held by the escape itself
   * (`escape`), which is what keeps it from re-planning its leg out of the
   * haven and back into the lair, and the runner will not plan while this walk
   * is running. Every outcome is said: a route, a refusal, or a room that never
   * resolved within `tuning.session.retreatPatienceMs`, which is how long a
   * move and one look take.
   */
  walkHomeIfDue(state: CharacterState): void {
    const retreat = this.retreat;
    if (retreat === null) return;
    if (state.phase !== 'in-game') {
      this.retreat = null;
      return;
    }
    const now = Date.now();
    if (state.inCombat) {
      if (now - retreat.armedAt > tuning().session.retreatPatienceMs) {
        this.retreat = null;
        this.session.notice(t('session.safety.retreatGaveUp', { room: retreat.room }), HOME);
      }
      return;
    }
    if (state.room.map === null || state.room.number === null) {
      if (now - retreat.armedAt > tuning().session.retreatPatienceMs) {
        this.retreat = null;
        this.session.notice(t('session.safety.retreatUnplaced', { room: retreat.room }), HOME);
      }
      return;
    }
    /*
     * `*Combat Off*` lands before the room the escape moved into does, so at
     * the first out-of-combat state the room on record is still the one the
     * escape was sent from — and a route planned from there is a route from a
     * room the character has left. Wait for the room to change. A move the
     * server refused — a shut door on the only rung that had one — leaves the
     * character where it was with the fight over some other way, so after
     * `tuning.session.retreatSettleMs` the room on record is taken as the
     * truth.
     */
    const here = roomId(state.room.map, state.room.number);
    if (here === retreat.from && now - retreat.armedAt < tuning().session.retreatSettleMs) return;
    /*
     * And not while a move is still unanswered, which since the escape became a
     * **move** is the ordinary case rather than a corner: the `Location:` line
     * the server prints ahead of a room block is a state change, and the room
     * that answers the step out arrives after it. `Walker.start` refuses on
     * exactly this fact — a route planned across an outstanding move has the
     * move already in flight as its first step — so asking it here only to be
     * refused would be the same question asked a beat too early.
     *
     * **Waited on rather than counted.** The refusal below spends `this.retreat`
     * before it reports, so a transient answer of *no* would drop the walk home
     * for good; the room that is already arriving is what makes the answer yes.
     * `LoopRunner.advance` waits on this fact for the same reason. Bounded by
     * the same patience as the two waits above, so a move the server swallowed
     * cannot hold the haven open all evening.
     */
    if (this.tracker.pendingMoves > 0) {
      if (now - retreat.armedAt > tuning().session.retreatPatienceMs) {
        this.retreat = null;
        this.session.notice(t('session.safety.retreatUnplaced', { room: retreat.room }), HOME);
      }
      return;
    }
    this.retreat = null;
    const found = this.errands.findStop(splitStop({ room: retreat.room }));
    if (typeof found === 'string') {
      this.session.notice(
        t('session.safety.retreatRefused', { room: retreat.room, reason: found }),
        HOME
      );
      return;
    }
    // Priced as every other route is — retreating through a gate this
    // character cannot pay is not a retreat.
    const route = this.errands.routeBetween(here, roomId(found.map, found.room), 'walk');
    if (typeof route === 'string') {
      this.session.notice(
        t('session.safety.retreatRefused', { room: retreat.room, reason: route }),
        HOME
      );
      return;
    }
    /*
     * Never held for health: this walk exists *because* the character is hurt,
     * and waiting to be better leaves it bleeding beside the lair it just
     * fled. Nor for a fight, which is the same sentence about the other
     * threshold — a retreat that stood still until the fight was over is a
     * retreat that never happened.
     */
    const refused = this.walker.start(route, state, {
      // Announced — running away is exactly the thing that has to be said out
      // loud — and still nothing the player asked for.
      asked: false,
      holdWhenHurt: false,
      resumeAfterFight: false,
      /*
       * Nor picked back up after a lost connection. It exists for a fight,
       * and a socket dropping ends whatever fight there was the way a death
       * does; a walk home resumed through the player's own defaults would
       * hold for health on the way, which is the "bleeding beside the lair"
       * the two options above refuse. The health and the retreat thresholds
       * decide afresh from wherever the character is standing when it is
       * back, which is what they do on every line anyway.
       */
      resumeAfterLoss: false,
      // The rest of the run, timed to the rounds (todo 00).
      offRounds: true
    });
    if (refused !== null) {
      this.session.notice(
        t('session.safety.retreatRefused', { room: retreat.room, reason: refused }),
        HOME
      );
      return;
    }
    this.homeward = retreat.room;
    const planned = { room: retreat.room, stepCount: route.steps.length };
    const running = this.walker.progress.pace === 'running';
    this.session.notice(
      running
        ? t('session.safety.retreatPlannedRunning', planned)
        : t('session.safety.retreatPlanned', planned),
      HOME
    );
    this.session.decided({
      at: now,
      action: 'retreat',
      because: running
        ? t('session.safety.retreatBecauseRunning', { room: retreat.room })
        : t('session.safety.retreatBecause', { room: retreat.room }),
      acted: true
    });
  }

  /**
   * Collect what the way needs, then walk it (todo 07).
   *
   * The one door for *collect it first* — the route panel's tick beside its
   * *Walk it*, offered on whichever way is on screen where that way names
   * items (`itemsWanted`) — every one of them, fetched in turn. The errand
   * reports its own refusal back to the window that pressed, because a person
   * is looking at the answer. Walk it keeps auto-combat on for the way where
   * the fetch turned it on (`CombatForFetch`).
   */
  collectThenWalk(
    items: Array<{ id: number; name: string }>,
    route: Route,
    run = false
  ): string | null {
    const portals = this.portalsRefused(route, 'person');
    if (portals !== null) return portals;
    this.dropLegFetch(t('session.loop.stoppedForRoute'));
    this.dropHeldStart(t('session.loop.stoppedForRoute'));
    this.outfit.abandon(t('session.loop.stoppedForRoute'));
    // The way on the card is the way chosen: the walk after the fetch joins it (issue 26).
    return this.choosing(
      route,
      () => this.fetchThenWalk(items, route, run, !run),
      (refused) => refused === null
    );
  }

  /** `collectThenWalk`, or a way's item fetched again (`fetchAgain`), which no Walk it pressed. */
  private fetchThenWalk(
    items: readonly WantedItem[],
    route: Route,
    run: boolean,
    walkIt: boolean
  ): string | null {
    const wanted = this.fetchesFor(items, route.steps.at(-1)?.to, route.portalsShut);
    return this.switchedOnFor(() => {
      const destination = route.steps.at(-1)?.name;
      const owed = { route, run, walkIt };
      return this.collectOutfitted(wanted, walkedWay(route), owed, () => {
        const refused = this.fetchThenWalk(items, route, run, walkIt);
        if (refused === null) return;
        this.session.notice(
          destination === undefined
            ? refused
            : t('session.walk.notResumed', { destination, reason: refused })
        );
      });
    });
  }

  /**
   * A way's items, each fetched where the engine's plan to `to` gets it, else
   * as named; `shut` are the portals the way goes around.
   */
  private fetchesFor(
    items: readonly WantedItem[],
    to: RoomId | undefined,
    shut?: PortalsShut
  ): Wanted[] {
    const made = to === undefined ? null : this.errands.planTo(to, shut);
    const planned = new Map(
      wantedFrom(made === null ? [] : plannedFetches(made)).map((item) => [item.id, item])
    );
    return items.map((item) => planned.get(item.id) ?? item);
  }

  /**
   * `wanted` fetched and `owes` walked, the party outfitted for `way` first
   * as `walkRoute` does: Rayzor bought his own raft and led Brakkle into the
   * Silver River without one (2026-11-06). Once the members carry one,
   * `again` asks for the collect again and the item errand fetches this
   * character's own. A refusal, or null once the outfit or the errand has it.
   */
  private collectOutfitted(
    wanted: Wanted[],
    way: Route,
    owed: { route: Route; run: boolean; walkIt: boolean } | null,
    again: () => void
  ): string | null {
    const rooms = this.roomsOn(way.steps);
    const outfitted = this.outfitFor(rooms, null, again);
    if (outfitted.kind === 'refused') return outfitted.why;
    if (outfitted.kind === 'held') return null;
    const { current } = this.tracker;
    if (owed === null) return this.itemErrand.collect(wanted, null, current);
    return this.itemErrand.collect(wanted, owed.route, current, owed.run, owed.walkIt);
  }

  /**
   * What the way to the stopped lap's stop wants fetched first (`lapFetch`),
   * collected as the route panel's collect-then-walk does, with nothing
   * walked after: `LoopRetry` walks the lap on.
   */
  private collectForLap(): LapCollect {
    const heading = this.loops.heading;
    if (heading === null) return { kind: 'nothing' };
    // A leg long to plan is left to the lap, which has it planned off this thread: refused
    // there, it is kept, and the next try reads it here.
    const leg = this.quickLeg(heading);
    if (leg === null) {
      this.session.notice(t('automation.loopRetry.planningLong'), 'loop-retry');
      return { kind: 'nothing' };
    }
    return this.collectForLeg(leg, heading, () => {
      const next = this.collectForLap();
      if (next.kind === 'refused') this.session.notice(next.why, 'loop-retry');
    });
  }

  /** What a refused leg to `to` wants fetched, set going; `again` is called once the party has theirs. */
  private collectForLeg(leg: Route | string, to: RoomId, again: () => void): LapCollect {
    const fetch = lapFetch(leg, (items) => this.fetchesFor(items, to));
    if (fetch.kind !== 'fetch') return fetch;
    const refused = this.collectOutfitted(fetch.wanted, fetch.way, null, again);
    if (refused !== null) return { kind: 'refused', why: refused };
    return this.collectingForLap
      ? { kind: 'collecting', items: fetch.wanted.map((item) => item.name).join(', ') }
      : { kind: 'nothing' };
  }

  /** The lap a boss leg's trip was for is replaced: its trip ends with it, said. */
  private dropLegFetch(reason: string): void {
    if (this.legFetch.busy) this.itemErrand.abandon(reason);
    this.legFetch.reset();
  }

  /**
   * Every member led along a boss leg gets what its rooms' spells and exits
   * ask of each of them, the way past a random landing read from one of its
   * rooms. Nobody is there to choose on the card where one cannot be got, so
   * this asks the outfit itself and not `PartyKeys`. `afresh` asks every
   * member again: the last trip used up the potion they said they carry. An
   * `optional` want is worked on that first asking alone: whoever still goes
   * short would be asked again each time the leg is planned, until it is given up.
   */
  private outfitForLeg(leg: Route, to: RoomId, afresh: boolean): OutfitVerdict {
    const members = ledMembers(this.tracker.current);
    if (members.length === 0) return { kind: 'go' };
    const landing = leg.steps.at(-1)?.scatter?.landing;
    const past =
      landing === undefined
        ? null
        : this.errands.routeBetween(roomId(landing.map, landing.low), to, 'lap');
    const steps =
      past === null || typeof past === 'string' ? leg.steps : [...leg.steps, ...past.steps];
    const stoppers = this.roomHazards.partyStoppersAlong(this.roomsOn(steps));
    const wants = [
      ...stoppers.filter((stopper) => afresh || stopper.optional !== true).map(stopperWant),
      ...this.keysAlong(steps).map(keyWant)
    ];
    if (afresh)
      for (const want of wants) for (const who of members) this.remotes.stoppers.used(who, want);
    return this.outfit.consider(wants, this.tracker.current, false, () => {});
  }

  /** The stopped lap's leg to `heading`, or null where it takes long to plan (`world.routeReadMainMs`). */
  private quickLeg(heading: RoomId): Route | string | null {
    const { headingKind, avoided } = this.loops;
    // As the lap plans it (`stopLeg`), or its kept refusal is not found.
    const options = avoided.size > 0 ? { avoided } : {};
    const ms = tuning().world.routeReadMainMs;
    return this.errands.legWithin(ms, heading, options, headingKind ?? 'lap');
  }

  /** Whether the outfit or the item errand `collectForLap` set going still has the character. */
  private get collectingForLap(): boolean {
    return this.itemErrand.running || this.outfit.busy;
  }

  /** What holds a stopped lap's next try now, or null (`retryHeld`). */
  private retryHeldBy(state: CharacterState): string | null {
    return retryHeld({
      inRealm: state.phase === 'in-game',
      automationOn: this.automationConfig.enabled,
      fighting: fightHere(state, this.signs, Date.now()),
      moving: this.walker.walking || this.tracker.pendingMoves > 0,
      running: this.escaping,
      onTrip: this.holdsTrips(),
      partyHolds: this.partyHolds()
    });
  }

  /**
   * The stopped lap walked on for `LoopRetry`. A lap further off than
   * `walk.resumeAskSteps` allows is walked back with the figure said, as a
   * hunt's walk is: nobody is there to answer, and `walk.retryFailedLoop` is
   * the consent. The retry's own trip to a shop moves the character, and so
   * does a run or a teleport landing during the wait. A figure that grew
   * between the two measures is a refusal. A leg refused with legs to spare
   * (`walk.failedLegs` raised since the stop) is the lap skipping a stop,
   * which is the lap walking on.
   */
  private retryLap(): string | null {
    if (this.loops.progress.status !== 'stopped') return t('automation.loops.refusalNotStopped');
    // The sentence play's question opens with (`MovementPrompt`), said in place of asking.
    const farBack = (asked: MovementConfirm): string =>
      t('movement.wanderedFromLoop', { loopName: asked.name, stepCount: asked.steps });
    let answer = this.resumeLoop(this.tracker.current, null, 'retry');
    if ('confirm' in answer) {
      this.session.notice(farBack(answer.confirm), 'loop-retry');
      answer = this.resumeLoop(this.tracker.current, answer.confirm.steps, 'retry');
    }
    if ('confirm' in answer) return farBack(answer.confirm);
    if ('started' in answer || this.loops.progress.status !== 'stopped') return null;
    return answer.refused;
  }

  /**
   * Go and get one item, walking nowhere after: the item card's and the
   * palette's *Acquire*. The same errand as *Collect it first*, with no way
   * owed; switched on for the press like any route the player sends.
   */
  acquireItem(item: WantedItem): string | null {
    return this.switchedOnFor(() => this.itemErrand.acquire(item, this.tracker.current));
  }

  /**
   * A route the player sent the character on or picked back up, walked with
   * automation turned back on if it was off (todo 03). A character hangs up hurt, the player
   * turns automation off to log back in, then picks a room to run to: the
   * press is the player asking for automation again, and refusing it costs
   * the seconds the run was for. A walk that is refused anyway leaves the
   * switch off as it was.
   */
  switchedOnFor(walk: () => string | null): string | null {
    const go = (): string | null =>
      this.autoRest.around('walk', () => {
        // The player's own press outranks a stopped lap's next try, which would walk over it.
        this.retry.cancel(t('automation.loopRetry.sentElsewhere'));
        return walk();
      });
    if (this.session.config().enabled) return go();
    const run = switchedOn((on) => this.session.switchAutomation('automation', on), go);
    if (!run.written) return t('session.walk.automationNotOn');
    if (run.answer === null) this.session.notice(t('session.walk.automationOn'));
    return run.answer;
  }

  /**
   * Why a way whose fares are over the share cannot be walked yet, or null
   * (todo 20261024-0804-01): the panel asks first, and a walk the player
   * pressed there carries the answer (`Route.fare.accepted`) for at least
   * what the way charges now. Go to and `@goto` say what it costs and where
   * to answer. A purse still short after `FareCash` drew is refused.
   */
  private fareUnpaid(route: Route, drawn: boolean): string | null {
    const fare = this.errands.fareOf(route);
    const over = fare !== null && fareOverShare(fare);
    const accepted = route.fare?.accepted === true && route.fare.copper >= (fare?.copper ?? 0);
    if (fare !== null && over && !accepted) {
      const words = { fare: coinWords(fare.copper), share: fare.share };
      return fare.wealth === null
        ? t('session.walk.fareUnread', words)
        : t('session.walk.fareOverShare', { ...words, wealth: coinWords(fare.wealth) });
    }
    // The server takes a fare from the purse (`TextBlockPart.cs` `price`); `FareCash` draws it once.
    const short = fare === null ? null : fareShortfall(fare);
    if (!drawn || fare === null || short === null) return null;
    return t('session.walk.fareDrawFirst', {
      fare: coinWords(fare.copper),
      purse: coinWords(fare.copper - short),
      short: coinWords(short)
    });
  }

  /**
   * The press on the plan the panel is showing — the one door a person's own
   * route comes through (`Invoke.walkRoute`).
   *
   * **A plan is drawn from where the character stood when it was drawn**, and
   * between the drawing and the press a lap, a party leader or a retreat moves
   * it. `Walker.start` then refuses: the plan's first step leaves a room the
   * character is not in, so walking it would send the wrong command from the
   * wrong place. That refusal is correct and was the whole answer, which left
   * the reader looking at a panel whose only button had just failed and whose
   * only remedy was to draw the same plan again by hand.
   *
   * So the way pressed is the way chosen (`ChosenRoute`), joined from here at
   * its nearest room ahead and walked, however far the character has gone
   * since it was drawn (the user, 2026-12-10: a press made while a walk or a
   * lap is moving the character is not held up because the rooms changed;
   * 2026-12-23: the way pressed, never another way to the same room).
   *
   * One thing still puts **a new plan** back on screen instead of walking:
   * what the walk to the way asks for. A key, a level, a toll, a door nobody
   * here can force, an item a river wants, anything the pressed way did not
   * (`newDemands`). The press on the plan handed back is measured afresh. A
   * press that does not start leaves the way chosen before it.
   *
   * A press made with a move unanswered is kept until the move is answered and
   * comes back through here (`walkForPlayer`, `PressOwed`).
   *
   * `run` is *Run it* (todo 06): the same press with auto-combat turned off
   * first and left off. A redrawn plan carries nothing; the next press says it
   * again.
   *
   * `route.stopsBefore` is *Stop before entering* (todo 157): `route` ends in
   * the room before it, or in a random landing on the way to it (`stopShort`).
   * The redraw is planned to it and cut the same, and a plan handed back is
   * whole, for the panel's toggle to trim once.
   */
  walkPlan(route: Route, run = false): WalkStart {
    // A one-click walk opens the panel on this refusal.
    const portals = this.portalsRefused(route, 'person');
    if (portals !== null) return { refused: portals };
    // Before the join: a join made now would start in the room being left.
    if (this.keptForMove(route, run)) return { started: true };
    return this.choosing(
      route,
      () => this.pressed(route, run),
      (answer) => 'started' in answer
    );
  }

  /**
   * A way a person chose by naming where to go (the palette's or a macro's
   * Go to, a remote `@goto`), walked as the way chosen (`ChosenRoute`). A
   * remote's is refused to its sender, never kept for a move (`walkRoute`).
   */
  walkChosen(route: Route, run = false, by: 'person' | 'remote' = 'person'): string | null {
    // A remote's `@goto` is nobody at this keyboard agreeing to a portal; a macro is the player's own.
    const portals = by === 'remote' ? this.portalsRefused(route, by) : null;
    if (portals !== null) return portals;
    return this.choosing(
      route,
      () => (by === 'person' ? this.walkForPlayer(route, run) : this.walkRoute(route, run)),
      (refused) => refused === null
    );
  }

  /**
   * Why `route` is not walked: a room portal on it this character asks about
   * that the press did not agree to (issue 29), said in the console. Null
   * where there is none.
   */
  private portalsRefused(route: Route, by: 'person' | 'remote'): string | null {
    const refused = portalRefusal(route, this.errands.portalsUnagreed(route), by);
    if (refused !== null) this.session.notice(refused);
    return refused;
  }

  /** `act` with `route` the way chosen, the way chosen before it put back where `went` says it did not start. */
  private choosing<T>(route: Route, act: () => T, went: (answer: T) => boolean): T {
    const before = this.chosen.saved();
    this.chosen.choose(route, this.tracker.current);
    const answer = act();
    if (!went(answer)) this.chosen.restore(before);
    return answer;
  }

  /** `walkPlan` once the way pressed is the way chosen. */
  private pressed(route: Route, run: boolean): WalkStart {
    const here = roomAddress(this.tracker.current.room);
    const end = route.steps.at(-1)?.to ?? null;
    /*
     * Standing where it was drawn from, or nothing to measure against — an
     * unplaced character, or an empty plan. The walker's own refusal is the
     * honest answer to all three, and it is the answer the panel already draws.
     */
    if (here === null || end === null || here === route.steps[0]!.from) {
      return this.started(route, run);
    }
    const walked = this.joinChosen(end) ?? t('automation.walk.refusalNoRoute');
    if (typeof walked === 'string') return { refused: walked };
    if (walked.steps.length === 0) return { refused: t('automation.walk.alreadyThere') };
    // A portal on the way joined that the press did not agree to is asked like any new demand.
    const unagreed = this.errands.portalsUnagreed({
      ...walked,
      portalsAgreed: route.portalsAgreed ?? []
    });
    const demands = [...newDemands(route, walked), ...portalWords(unagreed)];
    if (demands.length > 0) {
      // The panel shows the ways from here, every one beside the first, as its whole read has them.
      const destination = route.stopsBefore ?? end;
      const reads = { alternatives: true, drawOn: true };
      const whole = this.errands.planFromHere(destination, reads, 'walk');
      // The joined way, where no whole plan came, carries its portal question too.
      const shown = typeof whole === 'string' ? this.errands.asked(walked) : whole;
      return { replanned: { route: shown, demands } };
    }
    // Said out loud, like every other fallback: the steps about to be walked
    // are not the steps that were read, however small the difference.
    this.session.notice(
      t('session.walk.replanned', {
        destination: walked.steps.at(-1)!.name,
        steps: stepsExpected(walked.steps)
      })
    );
    return this.started(walked, run);
  }

  /** `walkRoute`'s answer as the press's union. */
  private started(route: Route, run: boolean): WalkStart {
    const refused = this.walkForPlayer(route, run);
    return refused === null ? { started: true } : { refused };
  }

  /**
   * A route a person asked for, the master switch turned on for it: the
   * refusal, or null.
   *
   * With a move unanswered the room on the books is the one being left, and
   * `Walker.start` would refuse this plan (`refusalMoveInFlight`). That is
   * most presses made while a route or a loop walks, so the press is kept and
   * asked again from the room the move ends in (the user, 2026-12-10). Only a
   * person's press is kept: `@goto` comes through `walkRoute` and is refused
   * to its sender as before.
   */
  walkForPlayer(route: Route, run = false): string | null {
    if (this.keptForMove(route, run)) return null;
    return this.switchedOnFor(() => this.walkRoute(route, run));
  }

  /** Whether a move is unanswered, the press then kept for its answer (`PressOwed`). */
  private keptForMove(route: Route, run: boolean): boolean {
    if (this.tracker.pendingMoves === 0) return false;
    this.pressOwed.keep(route, run);
    return true;
  }

  /** Whether a detour's walk owes the route it interrupted (`walkOnAfterErrand`). */
  get owesRoute(): boolean {
    return this.errandOwes !== null;
  }

  /**
   * How many moves apart two rooms are, or null where the realm cannot say.
   *
   * `stepsFromStop`'s question asked of two rooms the character is standing in
   * neither of — priced by the same traveller, so *how far have I wandered*
   * and *what will it cost to walk* cannot disagree.
   */
  private stepsBetween(from: RoomId, to: RoomId): number | null {
    const route = this.errands.routeBetween(from, to, 'walk');
    return typeof route === 'string' || route.blocked ? null : route.steps.length;
  }

  /**
   * Start a route the player asked for — walked, or run (todo 06).
   *
   * The one place `walkAsked` is set: the panel's route, the one owed back
   * after a supply or item errand, and the one picked up after a lost
   * connection are all the player's. A loop's leg goes another way. A refused
   * start leaves whatever was walking exactly as it was asked for.
   *
   * **Run it is turn off, go.** The session's switch is off before this
   * returns, so the first room the walk reaches is judged with it off.
   */
  private startAsked(route: Route, run: boolean): string | null {
    // A press kept for a move's answer is let go for this walk, said.
    this.pressOwed.letGo(t('session.walk.pressReplaced'));
    // The party first: held while a member is asked for an exit's item, or the player is.
    if (this.heldForPartyKeys(route, route, run)) return null;
    const was = { asked: this.walkAsked, run: this.walkRun };
    this.walkAsked = true;
    this.walkRun = run;
    this.startingAsked = true;
    let refused: string | null;
    try {
      // *Run it* times its steps to the rounds (todo 00), and its start line is
      // said below once the combat switch has answered, so it is one line.
      refused = this.walker.start(route, this.tracker.current, { offRounds: run, startSaid: !run });
    } finally {
      this.startingAsked = false;
    }
    if (refused !== null) {
      this.walkAsked = was.asked;
      this.walkRun = was.run;
      return refused;
    }
    /*
     * `start` answers null for a walk that stopped inside it as well — a first
     * step the held arbiter refused to queue ends the walk before `start`
     * returns — so the walker is asked whether it is walking rather than the
     * return value read as *started*. Otherwise a run pressed with the stat
     * screen up wrote the switch off for a walk that never began and
     * reported success (on review). Nothing is walking now, whatever was
     * before.
     */
    const stopped = this.stoppedAtStart();
    if (stopped !== null) {
      this.walkAsked = false;
      this.walkRun = false;
      return stopped;
    }
    this.endWalkBack();
    this.round.keepFor(route.steps.at(-1)?.to);
    this.clearFor(route);
    if (run) this.session.notice(runStarted(route, this.combatOffForRun()));
    return null;
  }

  /** The player's own way, or the trip before it, replaces a walk back, which would have it run to its end. */
  private endWalkBack(): void {
    if (this.comeBack.active) this.comeBack.cancel(t('session.comeBack.ownRoute'));
  }

  /** Null where the walk `Walker.start` just answered for is going; otherwise why it stopped inside `start`. */
  stoppedAtStart(): string | null {
    return this.walker.walking
      ? null
      : (this.walker.progress.reason ?? t('automation.walk.stoppedAtStart'));
  }

  /**
   * The walk just started is a run: auto-combat off for the way, before the
   * first step. The one way a run begins, the player's, the hunt's (todo 15)
   * and a gear trip's. True where it was on and is now off, false where it
   * was already off, which leaves it off when the run ends.
   */
  combatOffForRun(): boolean {
    if (!this.session.switches.on('combat')) return false;
    this.session.switches.set('combat', false);
    this.combatHeldOff = true;
    this.heldCombat.runStarted();
    return true;
  }

  /**
   * A route the player asked for, with the supply list consulted first.
   *
   * The one path a person's own route takes (`Invoke.walkRoute`), and the
   * second of the two moments a supply errand may start — the first being a
   * running lap. Being about to travel is the whole reason the pack matters,
   * so the check happens here rather than on every status line: a character
   * standing still, freshly killed and stripped in the temple, is not about to
   * travel and has no business being walked to a shop.
   *
   * The errand takes precedence and the route is owed back, so the order is
   * shop, then go. Nothing is queued twice: the errand's walk is already out
   * by the time this returns, and the route is planned afresh from the shop
   * when the errand lets go (`walkOnAfterErrand`).
   */
  walkRoute(route: Route, run = false, fareDrawn = false): string | null {
    const fare = this.fareUnpaid(route, fareDrawn);
    if (fare !== null) {
      this.session.notice(fare, 'walk-fare');
      return fare;
    }
    this.fareCash.reset();
    /*
     * **One movement at a time.** A character is routing, looping or stopped
     * (`src/shared/movement.ts`), and a route asked for while a lap runs used
     * to start both: `Walker.start` supersedes the leg silently — it
     * deliberately raises no `ended` — so the lap sat waiting for a leg that
     * was never coming, then read the *route's* arrival as its own leg
     * landing and planned its next stop from wherever the player had gone.
     *
     * A **stopped** lap is left exactly where it is. It is the longer-lived of
     * the two memories and nothing about walking somewhere means giving it up:
     * stopping a lap to walk to a shop and pressing play on arrival is the
     * whole point of a stop being a pause.
     */
    if (this.loops.progress.status === 'running') {
      this.loops.stop(t('session.loop.stoppedForRoute'));
    }
    this.endWalkBack();
    this.errandOwes = null;
    // And the party being bought for the last walk: its hold would take this one (issue 27).
    this.dropLegFetch(t('session.loop.stoppedForRoute'));
    this.dropHeldStart(t('session.loop.stoppedForRoute'));
    this.outfit.abandon(t('session.loop.stoppedForRoute'));
    const owed = carriedRoute(route, run);
    const drawing = fareDrawn ? null : this.drawFareFirst(route, run);
    if (drawing !== null) return drawing.kind === 'held' ? null : drawing.why;
    /*
     * The party first (todo 20261021-1200-01): a member without a raft is
     * bought one and handed it, or the walk is refused naming them. This
     * character's own is the plan's (`leg` fetches it first). The route is
     * owed back and planned again from wherever the outfitting ends.
     */
    const outfitted = this.outfitFor(this.roomsOn(route.steps), null, () =>
      this.walkOnAfterErrand()
    );
    if (outfitted.kind === 'refused') return outfitted.why;
    if (outfitted.kind === 'held') {
      this.errandOwes = owed;
      return null;
    }
    const errand = this.supplies.considerBeforeWalk(this.tracker.current);
    if (errand === null) return this.walkOrBuy(route, run);
    this.errandOwes = owed;
    this.session.notice(
      t('session.supplies.beforeRoute', {
        item: errand.item.name,
        shop: errand.shopName,
        destination: owed?.name ?? t('session.supplies.beforeRouteNowhere')
      })
    );
    return null;
  }

  /**
   * A way whose fare the purse cannot pay: the shortfall drawn at a bank
   * first (`FareCash`), then the way planned again from the bank and walked,
   * the player's answer to the fare carried. Null where the purse pays it.
   */
  private drawFareFirst(route: Route, run: boolean): FareCashStart | null {
    const fare = this.errands.fareOf(route);
    const owed = carriedRoute(route, run);
    const short = fare === null ? null : fareShortfall(fare);
    if (fare === null || short === null || owed === null) return null;
    const walkOn = (): void => {
      const plan = this.planAsChosen(owed);
      const answered = route.fare?.accepted === true ? { fare: route.fare } : {};
      const refused =
        typeof plan === 'string' ? plan : this.walkRoute({ ...plan, ...answered }, run, true);
      if (refused !== null) {
        this.session.notice(
          t('session.walk.notResumed', { destination: owed.name, reason: refused })
        );
      }
    };
    return this.fareCash.start(short, fare.copper, fareRoom(route), this.tracker.current, walkOn);
  }

  /** A player's route, or the shorter way through a door whose key is bought on the way (`KeyBuying`). */
  private walkOrBuy(route: Route, run: boolean): string | null {
    const choice = this.keyBuying.choose(route, run, this.tracker.current);
    switch (choice.kind) {
      case 'walk':
        return this.startAsked(route, run);
      case 'listing':
        return null;
      case 'buy': {
        const way = stoppedAs(choice.way, route.stopsBefore);
        // A bought way through an exit the player chose to walk round is not taken.
        if (this.round.crosses(way)) return this.startAsked(route, run);
        // The way through the door its key opens is the way chosen from here on (`ChosenRoute`).
        this.chosen.choose(way, this.tracker.current);
        // The party first: nothing is bought while a member is asked, or the player is.
        if (this.heldForPartyKeys(way, route, run)) return null;
        return this.itemErrand.collect(choice.items, way, this.tracker.current, run);
      }
      default: {
        const never: never = choice;
        return never;
      }
    }
  }

  /**
   * Before `way` is walked for the player's `route`: whether its `Item:`
   * exits hold the walk while each member is asked for the item and one is got for them,
   * or while the player chooses where that failed (`PartyKeys`). Held,
   * the route is owed, and planned again from here once it may go. Asked by
   * `startAsked`, which every route of the player's starts through, and
   * before a key is bought for a way.
   */
  private heldForPartyKeys(way: Route, route: Route, run: boolean): boolean {
    const before = this.errandOwes;
    // Owed first: the item got for a member keeps what is owed where it fails.
    this.errandOwes = carriedRoute(route, run) ?? before;
    const verdict = this.partyKeys.consider(
      this.keysAlong(way.steps),
      this.tracker.current,
      true,
      () => this.walkOnAfterPartyKeys()
    );
    if (verdict.kind === 'go') this.errandOwes = before;
    return verdict.kind === 'held';
  }

  /** The members answered, or the player chose: the owed route planned again and walked, the keys bought as before. */
  private walkOnAfterPartyKeys(): void {
    this.walkOnAfterErrand((route, run) =>
      route.blocked
        ? (route.reason ?? t('automation.walk.refusalNoRoute'))
        : this.walkOrBuy(route, run)
    );
  }

  /**
   * The player's answer on the Navigation card where no item an exit
   * asks of everyone could be got for a member (`PartyShort`). `get` tries again;
   * `another-way` plans round every exit asking for it. Said either way, and
   * said where nothing waits on an answer.
   */
  answerPartyShort(choice: PartyShortChoice): void {
    // Going through the exit is the choice now, whatever was walked round before.
    if (choice === 'get' && this.partyKeys.shortfall !== null) this.round.clear();
    this.partyKeys.answer(choice, this.tracker.current);
  }

  /**
   * The walk `KeyBuying` held for the inventory, once it answers: the pressed
   * way where the pack holds every key it demands, else planned again from
   * here, or the pressed way where no answer came. A refusal is said, nobody
   * pressing now.
   */
  walkOnceListed(state: CharacterState): void {
    const held = this.keyBuying.released(state);
    if (held === null) return;
    const owed = carriedRoute(held.route, held.run);
    let refused: string | null;
    // The pressed way, where the listing holds every item it demands or it was never read.
    if (!held.listed || owed === null || this.holdsEveryKey(held.route, state)) {
      refused = this.startAsked(held.route, held.run);
    } else {
      const plan = this.planAsChosen(owed);
      if (typeof plan === 'string') refused = plan;
      else if (plan.blocked) refused = plan.reason ?? t('automation.walk.refusalNoRoute');
      else refused = this.walkOrBuy(plan, held.run);
    }
    if (refused !== null) this.session.notice(refused, 'key-buy');
  }

  /** Whether the listed pack holds every item a step of `route` demands. */
  private holdsEveryKey(route: Route, state: CharacterState): boolean {
    const rows = packRows(state.inventory);
    return route.steps.every((step) =>
      itemsDemanded(step.requirement ?? null).every((item) => packHolds(rows, item) === true)
    );
  }

  /**
   * One room back the way the character came, per press.
   *
   * The trail is a list of rooms and the move that joined each pair
   * (`CharacterTracker.trail`, `tuning.walk.trailSteps`), so going back is a
   * **route to the previous room**, never the opposite of the last direction:
   * a one-way exit has no opposite, a `Text:` exit (`go manhole`) is not a
   * direction at all, and a door may have shut behind the character. The
   * planner answers all three the way it answers every other journey.
   *
   * **Where the realm cannot do it in one step, the player is asked.** Going
   * back is a small gesture — a press, then another press — and a press that
   * silently becomes a fourteen-step journey round a one-way corridor is the
   * gesture meaning something the person did not intend. `confirmed` is the
   * figure they were shown, re-measured here on the way through, exactly as
   * `startMoving`'s is.
   *
   * The entry is given up when the character arrives (`settleStepBack`), so
   * the next press goes one further back rather than returning to where this
   * press started: a history that grows as it is walked is the naive reverse
   * with extra steps.
   */
  stepBack(confirmed: number | null): MovementStart {
    const state = this.tracker.current;
    if (state.phase !== 'in-game') return { refused: t('session.back.notInRealm') };
    if (this.tracker.pendingMoves > 0) return { refused: t('session.back.moveInFlight') };
    const leg = backLeg(this.tracker.trail, (to) => this.errands.planFromHere(to));
    if (leg.kind === 'nothing') return { refused: t('session.back.nothingBehind') };
    if (leg.kind === 'refused') {
      return {
        refused: t('session.back.noWay', { reason: leg.reason })
      };
    }
    // Standing in it already — the trail is behind the character rather than
    // in front of it. Give the entry up and let the next press do the walking.
    if (leg.kind === 'there') {
      this.tracker.retraced(leg.step);
      return { refused: t('session.back.alreadyThere') };
    }
    const { step: last, route: plan } = leg;
    const steps = plan.steps.length;
    const name = plan.steps.at(-1)?.name ?? last.from;
    if (steps > 1 && (confirmed === null || steps > confirmed)) {
      return { confirm: { kind: 'back', name, steps } };
    }
    // One movement at a time: a running lap or the player's route is stopped
    // out loud and keeps its place, for Play. No supply errand — being about
    // to travel is what makes the pack matter, and a step back is not
    // travelling.
    // Asked of a lap the party's wait stopped too, which then gives this as its reason.
    this.loops.stop(t('session.back.stoppedForBack'));
    if (this.walker.walking && this.walker.progress.asked) {
      this.walker.stop(t('session.back.stoppedForBack'));
    }
    // Kept before the step replaces it; a second press keeps the first's.
    const behind = this.playersUnfinished;
    this.errandOwes = null;
    // And the party's question about the walk stepped away from, their item or the player's choice.
    this.partyKeys.letGo();
    this.outfit.abandon(t('session.back.stoppedForBack'));
    // Unasked: a step, so a stopped lap or the route behind is still what Play picks up.
    const refused = this.walker.start(plan, state, { asked: false });
    if (refused !== null) return { refused };
    if (behind !== null) this.steppedOff = behind;
    this.steppingBack = { step: last, steps };
    return { started: true };
  }

  /**
   * The walk a back press asked for has ended: give the trail up, or not.
   *
   * Only an arrival pops the history, and only into the room that was asked
   * for — a walk stopped by a fight half way back leaves the trail true, so
   * pressing back again finishes the journey instead of skipping the room it
   * never reached.
   */
  private settleStepBack(arrived: boolean): void {
    const back = this.steppingBack;
    if (back === null) return;
    this.steppingBack = null;
    if (arrived) this.backSteps += back.steps;
    settleBack(back.step, arrived, roomAddress(this.tracker.current.room), (step) =>
      this.tracker.retraced(step)
    );
  }

  /** A movement started: the route stepped off and the steps back are behind it. */
  private leaveTheBackSteps(): void {
    this.steppedOff = null;
    this.backSteps = 0;
  }

  /**
   * Stop moving — the one stop, whichever of the two is running.
   *
   * There were three (`walk:stop`, `loop:stop`, `loop:pause`) and the player
   * had to know which of them applied before pressing one. They do not: a
   * character is routing, looping or stopped, and *stop* means the same thing
   * in all three sentences. See `src/shared/movement.ts`.
   *
   * **The lap first, then its leg.** `Walker.stop` reports `ended`
   * synchronously, and on a lap still running that is read as a stop the
   * client could not reach — a counted failure, and a fresh leg planned for a
   * walk nothing went wrong with. Stopped first, the runner reads the ending
   * as what it is.
   *
   * Nothing is forgotten either way: the lap keeps its place and the walker
   * keeps its route, which is what `startMoving` picks back up. `by` is the
   * sender of a `@stop`, named in the reason; null is the player's own press.
   *
   * The route a shop trip was owed is dropped and a notice says so. The trip
   * ends on the walk's ending and lets go, and `walkOnAfterErrand` then walked
   * the character on to the destination, so a stop started a walk (todo 15).
   */
  stopMoving(by: string | null = null): void {
    this.stopFor(personStop(by), true);
  }

  /**
   * This character started following `leader` (`You are now following
   * Festus.`): the same stop as a person's, since the leader moves it from
   * here and one step of its own takes it out of the party. Every trip ends
   * with it, each saying the reason.
   */
  private stopToFollow(leader: string): void {
    this.stopFor(followStop(leader), false);
  }

  /**
   * A lap stopped for good by the run that has it, with everything that would
   * start it again by itself: a start waiting on an item the party lacks
   * (`startLoop`), a member's `@wait`, a walk back for one, a retry. In
   * `stopFor`'s order, for its reasons. Members waited for on a lap that is
   * moving are left as they are.
   */
  endLap(reason: string): void {
    this.partyKeys.letGo();
    this.dropHeldStart(reason);
    this.outfit.abandon(reason);
    if (this.partyHolds()) this.partyWait.stopByPerson(reason);
    this.retry.cancel(reason);
    this.loops.stop(reason);
    this.comeBack.cancel(reason);
    this.walker.stop(reason);
  }

  /** The route owed after a trip, owed no longer, said. */
  private dropOwed(reason: string): void {
    const owed = this.errandOwes;
    this.errandOwes = null;
    if (owed !== null)
      this.session.notice(t('session.walk.notResumed', { destination: owed.name, reason }));
  }

  /** The stop itself. `pressed` is a person's Stop or `@stop`, which a cash run words its own way. */
  private stopFor(reason: string, pressed: boolean): void {
    // A walk home the player stops is not carried past the fight it stops in.
    this.dropWalkHome();
    this.dropOwed(reason);
    const held = this.keyBuying.drop();
    if (held !== null) {
      this.session.notice(t('session.walk.notResumed', { destination: held, reason }));
    }
    this.pressOwed.letGo(reason);
    // The members' answers, their item or the player's choice were for the walk now stopped.
    this.partyKeys.letGo();
    this.outfit.abandon(reason);
    this.dropHeldStart(reason);
    this.round.clear();
    this.fareCash.reset();
    this.journey = null;
    /*
     * Every wait that would walk on by itself (`picksUp`). A lap the party's
     * wait had stopped took nothing from `loops.stop` below, so a member
     * arriving walked it on after the player's Stop. A member away is let
     * go with it, so a route walked by hand after is not stopped for them.
     */
    this.partyWait.stopByPerson(reason);
    // The wait behind a portal held this walk; the next one is not held for it.
    this.remotes.stopRegroup(reason);
    // Before its trip and its walk back are ended below, or their ending would walk the lap on.
    this.retry.cancel(reason);
    this.heldTrip = false;
    this.aimedHold.forget();
    this.returnToMember.forget();
    // A hunt the party's wait holds outlives the lap's stop, so the stop ends it here.
    this.itemErrand.abandon(reason);
    if (this.loops.progress.status === 'running') this.loops.stop(reason);
    this.comeBack.cancel(reason);
    // Before the walk, so the leg's end is not read as a room to pass over.
    this.areaSearch.stop(reason);
    if (pressed) this.hostTrips.stop(reason);
    else this.hostTrips.giveUp(reason);
    const players = this.walker.walking && this.walker.progress.asked;
    this.walker.stop(reason);
    // After the stop, whose ending forgets the last one (`walkEnded`).
    if (players) this.keptResume.stopped();
    // The one door a person's stop comes through, so it is the one place that
    // can tell a hunt it was stopped *by somebody* rather than by the realm.
    this.hunt.noteStopped();
  }

  /**
   * Start moving: begin the named loop, or pick back up whatever was stopped.
   *
   * `loopName` is what the card's picker says, and it is only ever a *start*:
   * naming the lap that is already stopped means resume it where it is, which
   * is why the name is compared rather than obeyed. **Null is the picker's
   * resume entry** — *whatever is stopped*, named by main rather than by the
   * window, so the two can never disagree about which of the pair it was.
   *
   * **The wander check is the reason this returns a union rather than a
   * refusal string.** A stop is a pause, so the character may have been walked
   * — or killed and reborn in a temple on another map — a long way from
   * whatever it was walking, and picking it back up would send it on a journey
   * across the realm that nobody asked for. Past
   * `walk.resumeAskSteps` the window asks first and presses play again
   * with `confirmed`.
   *
   * **Both kinds measure the same thing**: how much further away the character
   * is now than when the movement stopped. A route knows what it had left
   * (`Walker.unfinished`); a lap is measured from the room it stopped in
   * (`LoopRunner.strayedFrom`). Walking on down something you were already
   * walking asks nothing, however far it still has to go — see `resumeLoop`,
   * and `mudengine-automation` for why the lap's own leg is not the figure.
   * `by` is the party only from `resumeMoving`, an errand only from one that
   * walks the lap on itself (`ResumedBy`). A player's Play that went walks on
   * from the party's waits (`PartyWait.beforePlay`); one refused or asked about
   * leaves them.
   */
  startMoving(
    loopName: string | null,
    confirmed: number | null,
    by: ResumedBy = 'player'
  ): MovementStart {
    const went = this.partyWait.beforePlay();
    const answer = this.moveOn(loopName, confirmed, by);
    if (by === 'player' && 'started' in answer) went();
    return answer;
  }

  private moveOn(loopName: string | null, confirmed: number | null, by: ResumedBy): MovementStart {
    const reading: PlayReading = {
      movement: this.session.movement(),
      loops: this.loops,
      loopNamed: (name) => this.session.loopNamed(name)
    };
    // The refusals no room changes, the press's own reading (`Play`, todo 762).
    const refused = refusesToPlay(reading, loopName);
    if (refused !== null) return { refused };

    // A name that is not the lap already stopped is a different lap, and
    // starting one is not resuming anything: it chooses its own nearest stop.
    const chosen = anotherLoop(reading, loopName);
    if (chosen !== undefined) return this.startAskedLoop(chosen);

    /*
     * Which of the two is picked back up is `movementOf`'s to say and not this
     * method's, so the card cannot draw one and play the other: the face on
     * screen and the thing play moves are the same reading of the same two
     * progresses. Anything else was refused above.
     */
    return reading.movement.kind === 'loop'
      ? this.resumeLoop(this.tracker.current, confirmed, by)
      : this.resumeRoute(confirmed);
  }

  /**
   * A lap the player asked for, once a raft it does without is dropped
   * (`RaftDrop`). A trip's own lap (a hunt, an item) goes to `startLoop`:
   * the way it is for may want the raft after. `runsIn` is *Run to Loop*.
   */
  startAskedLoop(loop: Loop, runsIn = false): MovementStart {
    // A loop asked for takes the place of one whose start still waits on its steps.
    this.lapPlan.letGo(t('session.loop.stoppedForLoop'));
    const go = (): MovementStart => this.startPlanned(loop, this.loops.reserveRun(), runsIn);
    const start = (): void => {
      // Whatever set off while the raft was dropped keeps the character (one movement at a time).
      const next = this.session.movement().moving
        ? { refused: t('automation.drop.raftLoopPassed', { loopName: loop.name }) }
        : go();
      if ('refused' in next) this.session.notice(next.refused, 'loop-advance');
    };
    const ahead = lapAhead(this.errands, loop, this.loops.joining(loop).stop);
    if (!this.raft.beforeLap(loop.name, ahead, start)) return go();
    return this.standForStart();
  }

  /**
   * A loop started over a shopping trip. The lap the trip holds is stopped with
   * it, or the next one starts still held for a trip that is gone; both before
   * the walk, whose end would have the trip plan its leg again.
   */
  private replaceTrip(why: string): void {
    if (this.supplies.current === null) return;
    if (this.loops.progress.status === 'running') this.loops.stop(why);
    this.supplies.replaced(why);
  }

  /** A loop's start waits: what was moving stops, and nothing walks on by itself meanwhile. */
  private standForStart(): MovementStart {
    // The lap before its leg, whose ending a running one counts as a stop it could not reach.
    const why = t('session.loop.stoppedForLoop');
    if (this.loops.progress.status === 'running') this.loops.stop(why);
    this.replaceTrip(why);
    this.walker.stop(why);
    // And what would walk on by itself meanwhile: an older lap's next try, a walk held for its keys.
    this.retry.cancel(why);
    this.keyBuying.drop();
    return { started: true };
  }

  /**
   * `startLoop` for a loop the player asked for, its steps read off this
   * thread where they take long to plan (`LapStartPlan`): the start waits for
   * them, and whatever set off meanwhile keeps the character. A trip's own
   * lap is planned in `startLoop`, since a trip reads a lap not yet running
   * as one that ended.
   */
  private startPlanned(loop: Loop, run: number, runsIn: boolean): MovementStart {
    const stops = this.lapStops(loop);
    const start = (steps: RouteStep[] | null): MovementStart =>
      this.startLoop(loop, run, runsIn, {
        lap: stops === null || steps === null ? null : { steps, stops },
        again: () => this.startPlanned(loop, run, runsIn)
      });
    if (stops === null) return start(null);
    const after = lapLegs(loop)
      .slice(stops.length - 1)
      .map(([from, to]) => [stops[from]!, stops[to]!] as const);
    const asked: LapAsked = { name: loop.name, stops, after };
    const way = this.lapPlan.ask(asked, (steps) => {
      const next = this.session.movement().moving
        ? { refused: t('session.loop.planPassed', { loopName: loop.name }) }
        : start(steps);
      if ('refused' in next) this.session.notice(next.refused, 'loop-advance');
    });
    return way === 'planning' ? this.standForStart() : start(way);
  }

  /**
   * A lap from the player (`startAskedLoop`) or a trip.
   *
   * **One movement at a time**: a lap starting takes the character off
   * whatever route it was walking, said out loud rather than superseded
   * silently by its own first leg — which is what `Walker.start` would do, and
   * the mirror of the failure `walkRoute` stops a running lap to avoid.
   *
   * `run` is the lap's number (`LoopRunner.reserveRun`), kept through a start
   * held for a stopper, so its asker can tell its lap from one started meanwhile.
   * `runsIn` runs the way to the loop: nothing is fought until it is reached.
   */
  startLoop(
    loop: Loop,
    run = this.loops.reserveRun(),
    runsIn = false,
    /** The lap's steps where they were read off this thread, and how the start is asked for again. */
    planned?: { lap: LapSteps | null; again: () => MovementStart }
  ): MovementStart {
    this.lapPlan.letGo(t('session.loop.stoppedForLoop'));
    this.replaceTrip(t('session.loop.stoppedForLoop'));
    if (this.walker.walking) this.walker.stop(t('session.loop.stoppedForLoop'));
    // Both destinations the walk was owed die with it: the shop it was going
    // to and the route it was shopping on behalf of are about a journey the
    // lap has just replaced.
    this.journey = null;
    this.errandOwes = null;
    this.dropLegFetch(t('session.loop.stoppedForLoop'));
    this.outfit.abandon(t('session.loop.stoppedForLoop'));
    this.leaveTheBackSteps();
    this.keyBuying.drop();
    /*
     * A lap is refused at its start, once, for a stopper anyone walking it
     * lacks (the user, 2026-10-21): this character's own copy is bought with
     * the members', and the lap is asked for again once everyone has one.
     */
    const lap = planned === undefined ? this.lapSteps(loop) : planned.lap;
    const again = (): void => {
      const next = planned === undefined ? this.startLoop(loop, run, runsIn) : planned.again();
      if ('refused' in next) this.session.notice(next.refused, 'loop-advance');
    };
    /*
     * And held at its start for an item an exit on it asks of everyone
     * (`PartyKeys`): the members are asked, and one is got for whoever has none. A
     * lap's stops fix its ways, so where that fails no other is offered.
     */
    const keyed =
      lap === null
        ? null
        : this.partyKeys.consider(this.keysAlong(lap.steps), this.tracker.current, false, again);
    if (keyed !== null && keyed.kind !== 'go') return { started: true };
    const outfitted: OutfitVerdict =
      lap === null ? { kind: 'go' } : this.outfitFor(this.roomsOn(lap.steps), lap.stops, again);
    if (outfitted.kind === 'refused') return { refused: outfitted.why };
    if (outfitted.kind === 'held') return { started: true };
    const refused = this.autoRest.around('loop', () =>
      this.loops.start(loop, this.tracker.current, run, runsIn)
    );
    if (refused !== null) return { refused };
    this.walker.forgetWay(); // a stopped route's line goes when a lap is planned
    this.light.beforeLap(loop, this.tracker.current);
    return { started: true };
  }

  /**
   * The stopped lap, from wherever the character now stands.
   *
   * What is asked about is the **difference**, exactly as a route's is: how
   * much further from the stop it was heading for the character is now than it
   * was when the lap stopped. A lap stopped for a breath and started again
   * from the same room has wandered nowhere and asks nothing, however far the
   * leg it was walking still had to go.
   *
   * *The distance to the stop is how far off the lap the character has got*
   * was this method's rule until todo 03 (2026-09-13), on the argument that a
   * leg is short by construction. It is not: the first leg of a lap across the
   * realm is a journey, and so is a leg between two stops the builder put a
   * map apart — so stopping such a lap mid-leg and pressing play said *this
   * character has wandered a long way* about a character that had not moved.
   *
   * The baseline is where it stood at the stop (`LoopRunner.strayedFrom`).
   * Where the client could not place that room, or cannot price the way from
   * it, the absolute distance is asked about instead: the question this
   * protects against is a journey nobody asked for, and an unmeasurable wander
   * is not evidence that there was none.
   *
   * An unplannable leg is not a long one: `resume` reports the real refusal in
   * the runner's own words rather than this guessing at it.
   */
  private resumeLoop(
    state: CharacterState,
    confirmed: number | null,
    by: ResumedBy
  ): MovementStart {
    const loop = this.loops.progress;
    const heading = this.loops.heading;
    if (heading !== null) {
      // Measured the way the lap will walk it, or the prompt quotes a detour
      // the leg will never take.
      const kind = this.loops.headingKind ?? 'lap';
      // A retry holds this thread for no long plan: how far it wandered is then not measured.
      const plan =
        by === 'retry' ? this.quickLeg(heading) : this.errands.planFromHere(heading, {}, kind);
      if (plan !== null && typeof plan !== 'string') {
        const owed = this.stepsFromStop(heading, kind);
        const wandered = plan.steps.length - (owed ?? 0) - this.backSteps;
        if (this.tooFar(wandered, confirmed)) {
          return {
            confirm: {
              kind: 'loop',
              name: loop.name ?? t('session.move.theLoop'),
              steps: wandered
            }
          };
        }
      }
    }
    // The lap picked back up takes the place of one whose start waits on a raft.
    if (this.raft.holding) this.raft.letGo(t('session.loop.stoppedForLoop'));
    this.lapPlan.letGo(t('session.loop.stoppedForLoop'));
    // And of a walk the party was asked about: a `{no}` would set off for a shop under the lap.
    if (this.partyKeys.holding) this.dropOwed(t('session.loop.stoppedForLoop'));
    this.partyKeys.letGo();
    const refused = this.autoRest.around('loop', () => this.loops.resume(state, by));
    if (refused !== null) return { refused };
    this.leaveTheBackSteps();
    const lap = this.loops.place;
    if (lap !== null) this.light.beforeLap(lap.loop, state);
    return { started: true };
  }

  /**
   * The stopped route: the steps a person's stop kept, or planned afresh from here.
   *
   * What is asked about is the **difference** — how much further away the
   * character is now than when it stopped — so walking on down a route you
   * were already walking asks nothing however long the route is.
   */
  private resumeRoute(
    confirmed: number | null,
    owed: UnfinishedRoute | null = this.playersUnfinished ?? this.steppedOff
  ): MovementStart {
    if (owed === null) return { refused: t('session.move.nothingToResume') };
    // The steps the stop kept where nothing has moved since (`KeptResume`), else planned from here.
    const kept = this.keptResume.way(owed.to);
    const plan = kept.kind === 'kept' ? kept.route : this.planAsChosen(owed);
    if (typeof plan === 'string') return { refused: plan };
    const wandered = plan.steps.length - this.stepsOwedNow(owed, plan) - this.backSteps;
    if (this.tooFar(wandered, confirmed)) {
      return { confirm: { kind: 'route', name: owed.name, steps: wandered } };
    }
    // Which of the two is walked, and why a way was planned, for the record.
    this.session.notice(keptWords(kept));
    // Through `walkRoute`, so a resumed route is consulted against the supply
    // list exactly as the one the player drew was: being about to travel is
    // what makes the pack matter, and resuming is being about to travel.
    const refused = this.walkForPlayer(plan);
    return refused === null ? { started: true } : { refused };
  }

  /**
   * The steps the stopped route owed, priced as `plan` is: the wander is
   * `plan` less this, so both sides are one traveller's, as a lap's are
   * (`stepsFromStop`). `owed.left` was priced at the start, before the fights,
   * health and odds since; against a plan made now it read a character
   * standing in the room it stopped in as 60 steps off (Rayzor on OCI,
   * 2026-12-08, an `@ok` refused three times). Where the way from the stop's
   * room cannot be priced, `left` is the figure.
   */
  private stepsOwedNow(owed: UnfinishedRoute, plan: Route): number {
    if (roomAddress(this.tracker.current.room) === owed.from) return plan.steps.length;
    const now = this.stepsBetween(owed.from, owed.to);
    if (now !== null) return now;
    this.session.notice(t('session.move.wanderFromLeft', { name: owed.name }), 'hunt-resume-ask');
    return owed.left;
  }

  /**
   * Whether this distance has to be asked about, given what was already
   * agreed to.
   *
   * **`confirmed` is the figure the player was shown**, not a flag, and the
   * distance is measured again on the way back through. A boolean was an
   * unconditional bypass: the prompt says *34 steps*, the dialog sits there
   * while the character is killed and reborn two maps away, and *walk it back*
   * then walks a hundred and twenty with nothing asked — the exact sequence
   * the prompt's own words describe. Agreeing to a journey is agreeing to
   * *that* journey, so anything longer is asked again.
   */
  private tooFar(steps: number, confirmed: number | null): boolean {
    if (steps <= this.automationConfig.walk.resumeAskSteps) return false;
    return confirmed === null || steps > confirmed;
  }

  /**
   * How far the stop the lap is heading for was from the character when the
   * lap stopped, or null where that cannot be measured.
   *
   * Null has one meaning and one reading: *not measurable*, never *zero*. The
   * room the lap stopped in may be unplaced (a dark room, a connection lost
   * before the client placed the character) or the way from it may be blocked
   * for this traveller, and either way `resumeLoop` falls back to the absolute
   * distance rather than treating an unknown baseline as *it was standing on
   * the stop*, which would be the one reading that never asks.
   */
  private stepsFromStop(heading: RoomId, kind: WalkKind): number | null {
    const from = this.loops.strayedFrom;
    if (from === null) return null;
    const route = this.errands.routeBetween(from, heading, kind);
    return typeof route === 'string' || route.blocked ? null : route.steps.length;
  }

  /**
   * The errand let go: walk on to where the player was going.
   *
   * Planned from where the character is standing rather than replayed, for
   * `pickUpAfterLoss`' reason — the shop is not on the route that was drawn,
   * and the way from it is a different set of steps. A refusal is said out
   * loud with the destination in it; the route is not owed twice either way.
   */
  walkOnAfterErrand(
    start: (route: Route, run: boolean) => string | null = (route, run) =>
      this.startAsked(route, run)
  ): void {
    const owed = this.errandOwes;
    // Owed still while a member is asked for an exit's item, or the player is (`PartyKeys`),
    // and while the party is outfitted: the outfit's own supply errand lets go before a raft is
    // handed over, and walking then sent `give` into a room the member had not reached (issue
    // 27). The outfit walks it on once everyone carries one.
    if (owed === null || this.partyKeys.holding || this.outfit.busy) return;
    this.errandOwes = null;
    const route = this.planAsChosen(owed);
    const refused = typeof route === 'string' ? route : start(route, owed.run);
    // Held again for the party's keys, which said so: the route is owed once more.
    if (refused === null && this.errandOwes !== null) return;
    this.session.notice(
      refused === null || refused === undefined
        ? t('session.walk.resumed', { destination: owed.name })
        : t('session.walk.notResumed', { destination: owed.name, reason: refused })
    );
  }

  /**
   * A death moves the character, and nothing may go on moving it afterwards.
   *
   * The realm puts a dead character in its area's temple. That is a room
   * nobody chose, several maps from wherever the route, the loop or the
   * retreat was planned — so every one of those is now a plan about a place
   * the character is not, and carrying on with it walks a one-life-lighter
   * character back towards what killed it. **Nothing here is a setting.** The
   * loop is stopped, not unconfigured; auto-combat, resting and the rest are
   * untouched, because standing in a temple deciding to heal is exactly right.
   *
   * Two things go, and they are the two that hold a *destination*:
   *
   * - **A running loop.** Stopped rather than forgotten, like every other
   *   stop: it keeps its place, and pressing play plans afresh from wherever
   *   the character is — which after this is the temple, and far enough from
   *   the lap that `startMoving` asks before walking it back.
   * - **An armed safe-haven retreat.** It is spent when the fight ends, and a
   *   death *is* the fight ending: without this the next status line plans a
   *   route from the temple to a haven chosen for a fight that is already
   *   over. Said out loud, like every other retreat outcome.
   *
   * The walk is the walker's own to end, on the same block — see its
   * `user-dies` case, which stops on the sentence rather than two lines later
   * on the temple's room block, and cancels every queued movement intent with
   * it. What has already reached the wire cannot be recalled; the queue is
   * where the decision is still revisable.
   */
  stopGoingAnywhere(): void {
    this.dropWalkHome();
    this.fareCash.reset();
    const held = this.keyBuying.drop();
    if (held !== null) this.session.notice(t('session.walk.keys.dropped', { destination: held }));
    const retreat = this.retreat;
    if (retreat !== null) {
      this.retreat = null;
      this.session.notice(t('session.safety.retreatDropped', { room: retreat.room }));
    }
    /*
     * A running lap is stopped; one already stopped **restates** why.
     *
     * The second half is not tidiness. `stop` is idempotent, so an
     * already-stopped lap took nothing from a death — and the party's wait
     * is only spent when a publish shows the lap in some state other than
     * `stopped`, which a skipped `stop()` never produces. A `@wait`, a death,
     * and then `@ok` therefore walked the character out of the temple on a
     * follower's say-so, past both guards. The claim is spent here explicitly,
     * where the fact that spends it is.
     */
    this.retry.cancel(t('session.loop.stoppedDied'));
    if (this.loops.progress.status === 'running') this.loops.stop(t('session.loop.stoppedDied'));
    else this.loops.restate(t('session.loop.stoppedDied'));
    this.partyWait.end();
    this.heldTrip = false;
    this.comeBack.cancel(null);
    // And the route stepped off: Play after a death asks afresh from the temple.
    this.leaveTheBackSteps();
    // And an errand: the shop it was walking to is several maps away now.
    // With it goes the route it was shopping on behalf of — a death is the
    // player's cue to decide what happens next, not the client's.
    this.errandOwes = null;
    this.pressOwed.letGo(t('session.supplies.abandonedDied'));
    // And the exits walked round and the way chosen: the temple is a fresh start.
    this.round.clear();
    this.chosen.clear();
    this.partyKeys.reset();
    this.supplies.abandon(t('session.supplies.abandonedDied'));
    // And the party's outfitting: the counter and the members are elsewhere now.
    this.outfit.abandon(t('automation.stoppers.abandonedDied'));
    this.dropHeldStart(t('automation.stoppers.abandonedDied'));
    // And the walk to a trainer, on exactly the same terms (todo 21).
    this.trainLevel.abandon(t('automation.train.abandonedDied'));
    // And the walk to the ganghouse or a counter with outgrown gear (todo 12).
    this.outgrown.abandon(t('automation.outgrown.abandonedDied'));
    // And a fetch from a stash, on the same terms (todo 05).
    this.hostTrips.abandon();
    // And a search of the area: its rooms are around the room it died in.
    this.areaSearch.abandon();
    // And the hunt: the lair it was walking to is several maps from the
    // temple. Not *stood down* — a death is not the player pressing stop — so
    // the next status line surveys again from wherever the character stands.
    this.hunt.noteLapStopped();
    // And the errand that was collecting a key: the route it was collecting
    // for starts somewhere this character no longer is.
    this.itemErrand.abandon(t('session.supplies.abandonedDied'));
    // And the quest run, on the same terms: the temple is not on its plan.
    this.questRunner.abandon(t('session.supplies.abandonedDied'));
    // And what is left of a talk-box line: its moves were typed from there.
    this.session.dropTyped(true);
    /*
     * And a route still owed from a lost connection — the third holder of a
     * destination, and the one with the narrowest window: dialled back into
     * the lair it was standing in and killed before the entry probe placed
     * it, the character would otherwise be walked out of the temple towards
     * the destination it was heading for before the link went.
     */
    const journey = this.journey;
    if (journey !== null) {
      this.journey = null;
      this.session.notice(
        t('session.walk.notResumed', {
          destination: journey.name,
          reason: t('session.loop.stoppedDied')
        })
      );
    }
  }

  /**
   * Whether an escape is still in flight.
   *
   * The retreat cooldown is the window an attempt has to work in — it is a
   * floor on retrying, not a rate limit — so it is also the window in which
   * starting a fight would undo it. Read from the same two numbers the escape
   * itself uses rather than kept as a second flag, because a flag and a
   * timestamp are two things that can disagree about whether a character is
   * running away.
   */
  isRetreating(): boolean {
    if (this.lastEscapeSent === 0) return false;
    /*
     * Not gated on `retreat.enabled`, and that is the point of reading the
     * *sent* clock rather than the asked one. `Safety.onPvpBlow` runs the escape
     * whatever the switch says — a player opening on this character is not a
     * health threshold — so a character with the retreat switched off and
     * `pvp.action: retreat` on had a real move going out in the `emergency`
     * band while this reported *nothing is running away*, which let auto-combat
     * queue an attack on the same status line and both go out inside the 350ms
     * gap. That is the client running from a room and swinging on the way out,
     * in the one situation where the five-minute window makes it most
     * expensive.
     */
    return Date.now() - this.lastEscapeSent < this.automationConfig.safety.retreat.cooldownMs;
  }
}

/**
 * The party's remotes that hold this character or walk it back, as `Remotes`
 * calls them. `travel` is read at the call: `Remotes` is built before `Travel`.
 */
export function partyRemotes(
  travel: () => Travel
): Required<Pick<RemoteEvents, 'pace' | 'walkBackFor' | 'comeBack' | 'described'>> {
  return {
    described: (from, name, exits) => travel().roomDescribed(from, name, exits),
    pace: (who, ready, left, said) => travel().pace(who, ready, left, said),
    walkBackFor: (who) => travel().walkBackFor(who),
    comeBack: (from, map, room, coming) => travel().walkBackTo(from, roomId(map, room), coming)
  };
}

/** The way a walk crosses: a blocked way's unlocked one, which names what it needs. */
function walkedWay(route: Route): Route {
  return route.blocked ? (route.unlocks ?? route) : route;
}
