/**
 * How a route walk is going.
 *
 * In `shared/` rather than beside the walker because the renderer draws this
 * and the main process produces it, and `shared/` is the only module both may
 * import. Dependency-free, like everything else here.
 */
import {
  asRoomReference,
  type Requirement,
  type RequirementKind,
  type RoomId,
  type RoomReference,
  type RouteStep
} from './world';
import { isBlinding, type Afflictions, type CharacterState, type Vitals } from './character';
import type { AutomationConfig, MovementConfig } from './config';
import type { ArrivalEstimate } from './arrival';

/** A room as a reader reads it, with where it is; null where the client could not place it. */
export interface NamedRoom {
  name: string;
  room: RoomReference | null;
}

/** A step still owed: the command that walks it and the room it enters. */
export interface AheadStep extends NamedRoom {
  command: string;
}

/** A room short of the destination where the walk does more than step. */
export interface WalkStop extends NamedRoom {
  /** Steps from where the character stands. */
  left: number;
  /** What is done there: the exit's obstacle, or the lever phrase. */
  what: string;
}

/**
 * Whether an exit needing this has the walk act in the room it leaves. A
 * condition the character meets or fails is passed or refused, and a door
 * with no lock to pick or bash is opened as part of the step (a figure of
 * `0` is the realm's `any`).
 */
export function stopsFor(need: Requirement): boolean {
  const kind: RequirementKind = need.kind;
  switch (kind) {
    case 'door':
      return (need.pickDifficulty ?? 0) > 0 || (need.bashDifficulty ?? 0) > 0;
    case 'key':
    case 'toll':
    case 'text':
    case 'item':
    case 'cast':
    case 'spell':
    case 'trap':
    case 'hidden':
    case 'timed':
    case 'room-spell':
    case 'unknown':
      return true;
    case 'level':
    case 'class':
    case 'race':
    case 'alignment':
    case 'ability':
      return false;
    default: {
      const never: never = kind;
      return never;
    }
  }
}

/** A gated step's obstacle in words, for the step being sent and the next stop. */
export function obstacleWords(step: Pick<RouteStep, 'obstacle' | 'requirement'>): string | null {
  return step.obstacle?.label ?? step.requirement?.raw ?? null;
}

/**
 * The next stop on the plan after the step in flight at `index`: the first
 * room an exit out of which `stopsFor`, else the plan's end where a lever
 * errand is walking to it (`lever` is what it says there). The step in
 * flight is left out, since its own obstacle is shown beside the step.
 */
export function nextStop(
  steps: readonly RouteStep[],
  index: number,
  lever: string | null
): WalkStop | null {
  for (let at = index + 1; at < steps.length; at += 1) {
    const step = steps[at]!;
    const what = obstacleWords(step);
    if (step.requirement === null || !stopsFor(step.requirement) || what === null) continue;
    const into = steps[at - 1]!;
    return { name: into.name, room: asRoomReference(into.to), left: at - index, what };
  }
  const last = steps.at(-1);
  if (lever === null || last === undefined || index >= steps.length) return null;
  return {
    name: last.name,
    room: asRoomReference(last.to),
    left: steps.length - index,
    what: lever
  };
}

/** The room a walk was asked to go to, whatever plan is in hand on the way. */
export interface WalkBound {
  to: RoomId;
  name: string;
  /**
   * The room the walk stops before (`Route.stopsBefore`), for a way planned to
   * `to` again. `to` is that room until the way from a random landing is planned.
   */
  stopsBefore?: RoomId;
}

/**
 * Where a walk is going and its next stop: `bound` is the destination, walking
 * or stopped, and the plan's end is only a stop where a lever errand is
 * walking to it (`lever`, what it says there). No walk is stated as null, not
 * laundered through a parser's refusal.
 */
export function wayAhead(
  steps: readonly RouteStep[],
  index: number,
  walking: boolean,
  bound: WalkBound | null,
  lever: string | null
): Pick<WalkProgress, 'destination' | 'destinationRoom' | 'stop'> {
  return {
    destination: bound?.name ?? null,
    destinationRoom: bound === null ? null : asRoomReference(bound.to),
    stop: walking ? nextStop(steps, index, lever) : null
  };
}

/**
 * What a walk is for, which decides how each of its legs is planned (todo 19):
 * a loop's `lap` by distance alone and the same every lap, a `trip` to a shop,
 * bank, trainer or item round a room the character ran from where a way round
 * is survivable, a `join` out to a loop's stop as a walk that does not go
 * round the monsters waiting at that stop, and every other `walk` as the
 * player's own route.
 */
export type WalkKind = 'lap' | 'trip' | 'join' | 'walk';

export type WalkStatus =
  /** Nothing planned. */
  | 'idle'
  /** A step is in flight and the client is waiting to confirm where it landed. */
  | 'walking'
  /** Every step confirmed. */
  | 'arrived'
  /** Ended early. `reason` says why. */
  | 'stopped';

export interface WalkProgress {
  status: WalkStatus;
  /**
   * Whether this is a journey **the player asked for**, rather than a leg
   * something else is walking: a loop's leg, a supply errand, the walk home
   * from a `safe-haven` retreat.
   *
   * Published because `movementOf` cannot do its job without it. A lap's legs
   * are walks, so after a lap is stopped the walker is left holding a stopped
   * route that is the lap's own footwork — and a card that reported *that* as
   * the route would be reporting the mechanism rather than the thing
   * happening, which is the whole failure the one-face card exists to fix.
   * True for an idle walker, which has walked nothing to be wrong about.
   */
  asked: boolean;
  /** Steps confirmed so far — not steps sent. */
  done: number;
  total: number;
  /** Where the route ends, for display. */
  destination: string | null;
  /**
   * The room the route ends in, so the name can be a control rather than
   * text: a room the character is not in opens in the route panel, as a room
   * clicked on the map does. Null when the route's id did not parse.
   */
  destinationRoom: { map: number; room: number } | null;
  /** The step being attempted, when walking. `to` is the room it leads into. */
  step: {
    command: string;
    name: string;
    note: string | null;
    to: { map: number; room: number } | null;
  } | null;
  /**
   * The rooms the route still runs through, beginning with the one the
   * character is standing in.
   *
   * This is what the map draws the route with, and it is *remaining* rather
   * than whole on purpose: the request was for the way ahead, with the rooms
   * already travelled coming off as they are walked. `done` and `total` say
   * how far through a route is as a fraction; a fraction cannot be drawn on a
   * map, and re-deriving the rooms in the renderer would mean shipping the
   * whole route and the index and asking every consumer to slice it the same
   * way.
   *
   * The first entry is the room the character is in rather than the next one
   * it enters, because a line has two ends: without it the leg out of the
   * current room could not be drawn at all, which is the one leg being walked.
   *
   * A stopped walk keeps the rooms it still owed until the next walk is
   * planned, so the player sees the whole way and can walk the rest by hand
   * (user, 2026-12-07); a room on it the character walks into takes the rooms
   * before it off (`KeptWay`). Empty once arrived.
   */
  path: RoomId[];
  /**
   * The rooms still to be entered, **named** and placed, in the order they come.
   *
   * `path` beside it is the same journey as ids, which is what a map draws
   * with; this is the same journey as words, which is what a reader needs.
   * Both, because neither answers the other's question: an id cannot be read
   * and a name cannot be placed.
   *
   * What it is for is the half of a walk the card never showed. A bar says how
   * far along, and the step being sent says what is happening now, and between
   * them they answer *what have I done* and *what am I doing* — leaving *what
   * is left*, which is the one a player actually acts on. Each carries the
   * command that walks it, so a stopped way can be typed by hand. Kept and
   * trimmed the same as `path`.
   */
  ahead: AheadStep[];
  /**
   * The next room on the way where the walk does more than step, or null
   * where it only walks from here to `destination`. Null unless walking. The
   * card counts down to it, since the whole journey's count says nothing
   * about the lever or the branch before it (the user, 2026-11-13).
   */
  stop: WalkStop | null;
  /**
   * Why it is no longer walking. Null while it still is.
   *
   * Always set when a walk stops, because "the bot stopped and I do not know
   * why" is the state this whole design exists to avoid.
   */
  reason: string | null;
  /**
   * Why the walk is standing still without having stopped. Null while it is
   * actually moving.
   *
   * A **hold is not an ending**, which is the distinction `LoopRunner` already
   * draws and for the same reason: a walk that stopped needs replanning from
   * wherever the character is, and one that is merely waiting will go on by
   * itself. Drawing them the same way would make a character recovering look
   * like a character that had given up.
   *
   * `health` is the character sitting the fight's damage off under
   * `automation.health.restBelow` before it travels on. `fight` is a fight
   * running in the room the route is standing in — which is the ordinary way
   * a journey across a realm full of monsters goes, and used to *end* the
   * route (2026-09-02): the character was left wherever the first wanderer
   * met it, and somebody had to notice and ask again.
   *
   * Reported rather than silent — a route that says *29 steps to Bank of
   * Godfrey* and does not move is otherwise indistinguishable from a broken
   * client, which is the failure every safety refusal here is written up to
   * avoid. It is reported *here* and not in the console: the card draws a
   * chip, the server has already said `*Combat Engaged*` in the room, and a
   * line per monster on a twenty-step journey is the chrome talking over it.
   */
  hold: WalkHold;
  /**
   * The client stopped the lap or route the player set going and walks it on
   * by itself: a party wait, a walk back for a member, an errand or a key or
   * fare before the route, a route carried over a lost connection
   * (`Travel.picksUp`). The transport keeps Stop for it (`Movement.onTrack`,
   * the user, 2026-11-07). The session's, not the walker's: see `WalkerProgress`.
   */
  pickUpOwed: boolean;
  /**
   * A route the player stopped and then stepped back from with the back
   * button: the walk is the step back, and the route is still there for Play
   * (`Travel.steppedOff`, the user, 2026-11-07). Also the session's.
   */
  routeBehind: boolean;
  /**
   * Leading, the walk stopped before it started because a member answered
   * that they do not carry an item an exit on the way asks of everyone, until
   * the player chooses (`PartyShort`). Null otherwise. Also the session's.
   */
  partyShort: PartyShort | null;
  /** Walking with auto-combat on, running with it off (todo 129), as the switch stands now. */
  pace: Pace;
  /**
   * The route ends in the room before a destination the player chose to stop
   * short of (*Stop before entering*, todo 157), so its arrival is where they
   * set off to wait. False for an idle walker.
   */
  stoppedShort: boolean;
  /**
   * When the walk is expected to end, projected at the last confirmed step
   * from the average a step has taken since the walk began, fights on the way
   * included (`ArrivalClock`). The card counts down to it. Null until a step
   * is confirmed, and for a walk that is not walking.
   */
  arrivalAt: number | null;
  /**
   * The time left split into running, fighting and resting, by stretch of
   * road, with the fights ahead weighed on the route worker
   * (`session/ArrivalReads.ts`). Null until the rooms are weighed, while not
   * walking, and with no worker; the card counts down from `arrivalAt` then.
   */
  estimate: ArrivalEstimate | null;
}

/** The rooms a run of steps passes through, starting where the first leaves. */
export const pathOf = (steps: readonly RouteStep[]): RoomId[] =>
  steps.length === 0 ? [] : [steps[0]!.from, ...steps.map((leg) => leg.to)];

/**
 * MegaMUD's two words for one movement, `Walking to %s` and `Running to %s`:
 * running is moving with auto-combat off (todo 129), the master switch's off
 * included, since nothing fights then either. `WalkProgress.pace` is this, and
 * every place the client names a movement under way reads it from there.
 */
export type Pace = 'walking' | 'running';

/** `combatOn` is the session's auto-combat switch (`HeldSwitch`). */
export function paceOf(automation: Pick<AutomationConfig, 'enabled'>, combatOn: boolean): Pace {
  return automation.enabled && combatOn ? 'walking' : 'running';
}

/**
 * The afflictions the server has stated that stand a walk still, as the walk
 * and the loop both carry them (`WalkHold`, `LoopHold`) — see
 * `afflictionHolding`. The list is the union's runtime half: a reader asking
 * *is this hold a condition?* asks `isAfflictionHold`, so a fourth condition
 * reaches every such reader by being added here.
 */
export const AFFLICTION_HOLDS = ['blind', 'held', 'poisoned', 'confused', 'afraid'] as const;
export type AfflictionHold = (typeof AFFLICTION_HOLDS)[number];

/** Whether a walk's or a loop's hold is a stated affliction being waited out. */
export function isAfflictionHold(hold: string | null): hold is AfflictionHold {
  return (AFFLICTION_HOLDS as readonly (string | null)[]).includes(hold);
}

/** What a stopped route still had to walk (`Walker.unfinished`), for play to pick up. */
export interface UnfinishedRoute extends WalkBound {
  left: number;
  /** The room the stopped route's next step leaves from. */
  from: RoomId;
}

/**
 * Why a walk is standing still. `blind`, `held`, `poisoned` and `confused`
 * are the afflictions the server has stated and the walk waits out —
 * MegaMUD's `IgnoreBlind` / `IgnorePoison` / `IgnoreConfusion` defaults,
 * which wait — see `afflictionHolding`. `held` is also taken for a hold the client could not
 * *name*: a step answered by a spell onset and then silence is a step
 * `CheckForHoldPerson` refused, whatever the realm says about that spell
 * (`Holds.onsetAnsweredStep`).
 *
 * `trap` is the step ahead firing a trap the character is not yet fit to
 * take: the walk rests to the figure `automation.health.restBeforeTraps`
 * names and then steps through — `Holds.holdForTrap`. A health hold by
 * another floor, drawn as resting.
 *
 * `resting` is a `rest` on the wire whose answer has not come back yet: the
 * walk waits a beat rather than breaking it. A rest and a step decided in the
 * same tick are both right at the moment they are made, and the step undid the
 * rest a millisecond later — see `Recovery.restInFlight` and todo 14. The
 * window is short and ends by itself, so this can never deadlock.
 *
 * `barrier` is a shut door the ladder could not get past *this time round*:
 * every `open`, pick and bash the step was given has been spent and the way
 * is still closed. It is a hold rather than an ending because the reasons it
 * failed are mostly temporary — the character is too hurt to spend another
 * bash, the lock wanted one more roll, somebody else is about to walk through
 * — and a route that ends at a door has to be noticed and asked for again by
 * hand. See `Barriers.holdAtBarrier`.
 */
export type WalkHold =
  | 'health'
  /** Mana under `restBelowMana`, until `restToMana` (todo 825). */
  | 'mana'
  | 'fight'
  | 'trap'
  | AfflictionHold
  | 'barrier'
  | 'searching'
  | 'resting'
  /** A room too dark to read, while the light that fixes it is on its way. */
  | 'dark'
  /** Leading, on the far side of a portal until the party rejoins (todo 839), or on a trip the party's wait holds. */
  | 'party'
  /** Leading, while a member here still fights a monster in this room (todo 20261023-1951-01). */
  | 'partyFight'
  /** Beside a monster whose row waits for health or mana before it is fought (`waitingOn`). */
  | 'waiting'
  /** Aboard, until the spells a paid passage put on the character run out (`ChanceWays.waitsOut`). */
  | 'passage'
  /** In a room whose own spell is the way on, until it moves the character. */
  | 'roomSpell'
  | null;

/**
 * A walk standing still for the character to be fit to travel, which the
 * card and the tab draw as resting: health, mana, a trap's floor, or a rest
 * asked for a beat ago.
 */
export function walkIsResting(hold: WalkHold): boolean {
  return (
    hold === 'health' ||
    hold === 'mana' ||
    hold === 'trap' ||
    hold === 'resting' ||
    hold === 'waiting'
  );
}

/** Leading, on the far side of a portal until the party rejoins or the player walks on (todos 839, 849). */
export function waitingForParty(walk: Pick<WalkProgress, 'status' | 'hold'>): boolean {
  return walk.status === 'walking' && walk.hold === 'party';
}

/**
 * The switches that let a walk go on through a stated condition, in the
 * template's order — the runtime half of `ConditionWaits`, read by the
 * settings pages and the migration that writes them into older files, so a
 * condition added to `afflictionHolding` reaches both. Paralysis has none.
 */
export const CONDITION_WAIT_KEYS = [
  'walkWhileBlind',
  'walkWhilePoisoned',
  'walkWhileConfused'
] as const satisfies readonly (keyof MovementConfig)[];
export type ConditionWaits = Pick<MovementConfig, (typeof CONDITION_WAIT_KEYS)[number]>;

/**
 * Which stated affliction stands a walk still, or null.
 *
 * **One predicate for the walker and the loop**, because two halves of one
 * gate in two files agree until one is edited (`fightIsRunning`'s own lesson).
 * Being held always holds, and there is no switch: a step while held is a
 * command spent to be refused, and nothing in the options can make that a
 * good idea. It is the whole family and not only paralysis — a knockdown,
 * webbing, a net, a freeze, a roar — because the server keeps one flag for
 * all of them (`CheckForHoldPerson`); see `CharacterState.afflictions.held`.
 * How long the hold may stand before one step is spent finding out whether
 * it is over is `tuning.walk.heldFallbackMs`, taken by both readers.
 * Blindness, poison and confusion hold unless the player says otherwise —
 * `walkWhileBlind`, `walkWhilePoisoned`, `walkWhileConfused` — because a blind
 * character walking into a lair cannot read the room it arrives in and misses
 * every swing, a confused one may have any step thrown away on the spell's
 * roll (`CheckConfusion`) so the walk spends commands for nothing, and MegaMUD's
 * own defaults wait all three out. Disease is not a movement matter and is
 * left to the cure. `unknown` never holds: nobody having said is not *yes*.
 */
export function afflictionHolding(
  afflictions: Afflictions,
  movement: ConditionWaits
): AfflictionHold | null {
  if (afflictions.held === 'yes') return 'held';
  // Always, like `held` (todo 66, open question 1): a step while afraid is
  // planned from a room the next spell tick may already have left.
  if (afflictions.afraid === 'yes') return 'afraid';
  if (afflictions.blind === 'yes' && !movement.walkWhileBlind) return 'blind';
  if (afflictions.poisoned === 'yes' && !movement.walkWhilePoisoned) return 'poisoned';
  if (afflictions.confused === 'yes' && !movement.walkWhileConfused) return 'confused';
  return null;
}

/** A room this character ran out of, and the moment it did. See `stillFled`. */
export interface FledRoom {
  room: RoomId;
  at: number;
}

/**
 * The rooms still too recently fled to run back into.
 *
 * **The escape must not retrace its own escape**, and the list that enforces
 * that used to be emptied the first instant the client saw no fight. A fight
 * against two monsters manufactures that instant for free: `*Combat Off*`
 * names the death of the current **target**, not the end of the fight, and the
 * dead leave the attacker list with the kill — so between one monster dying
 * and the second swinging again, the client sees nothing fighting at all. The
 * list emptied there, the next escape picked the room fled three seconds
 * earlier, and the character died in it. Four reproductions across three areas
 * and two monster families, implicated in every death recorded (todo 12).
 *
 * So the second test is a clock. A room fled within `forgetMs` stays forbidden
 * through that gap whatever the combat flag momentarily says; past it, the
 * fight it was fled from cannot still be the fight in progress.
 *
 * A clock rather than *the room is clear of what was hitting you* because the
 * client cannot see the room it left: the occupant list describes the room the
 * character is standing in now. The follower it is guarding against is in that
 * list, not the old one.
 */
export function stillFled(fled: readonly FledRoom[], now: number, forgetMs: number): FledRoom[] {
  return fled.filter((entry) => now - entry.at < forgetMs);
}

/**
 * Whether an escape landed: a named room that is not the one it left, by name
 * or by coordinates. The one reading for the walked escape
 * (`Travel.settleEscape`) and the teleport (`FleeGoto`, todo 813).
 */
export function landed(
  room: Pick<CharacterState['room'], 'name' | 'map' | 'number'>,
  before: Pick<CharacterState['room'], 'name' | 'map' | 'number'>
): boolean {
  if (room.name === null) return false;
  return room.name !== before.name || room.map !== before.map || room.number !== before.number;
}

/**
 * A party member without an item an `Item:` exit on the way asks of everyone
 * who walks it (the user, 2026-12-10), and none could be got for them: the
 * server stops a follower there and drops them from the party. The walk waits
 * for the player to choose between trying again and walking another way.
 */
export interface PartyShort {
  /** The members who answered that they carry none. */
  who: string[];
  /** The item, by the realm's name. */
  item: string;
  /** The room the first exit asking for it leads into. */
  into: string;
  /** Whether another way can be asked for: a route's own, never a lap's, whose stops fix its ways. */
  anotherWay: boolean;
}

/** The player's answer to a `PartyShort`. */
export const PARTY_SHORT_CHOICES = ['get', 'another-way'] as const;
export type PartyShortChoice = (typeof PARTY_SHORT_CHOICES)[number];

/** The choice off the wire, or null for anything else. */
export function asPartyShortChoice(value: unknown): PartyShortChoice | null {
  return PARTY_SHORT_CHOICES.find((choice) => choice === value) ?? null;
}

/** What the walker itself knows: everything but what the session owes past it, and the estimate. */
export type WalkerProgress = Omit<
  WalkProgress,
  'pickUpOwed' | 'routeBehind' | 'partyShort' | 'estimate'
>;

/** What the session adds to it. */
export type WalkOwed = Pick<WalkProgress, 'pickUpOwed' | 'routeBehind' | 'partyShort'>;

export const IDLE_WALK: WalkProgress = {
  status: 'idle',
  asked: true,
  done: 0,
  total: 0,
  destination: null,
  destinationRoom: null,
  step: null,
  path: [],
  ahead: [],
  stop: null,
  reason: null,
  hold: null,
  pickUpOwed: false,
  routeBehind: false,
  partyShort: null,
  pace: 'walking',
  stoppedShort: false,
  arrivalAt: null,
  estimate: null
};

/**
 * A portal step taken from a room nothing can be seen in, which the walker
 * does not nudge (todo 808). The room reader takes a reprint naming the room
 * being left as the portal not yet landed, but a dark block names nothing, so
 * from a blinding room the Enter's answer would spend the script's promise as
 * the landing. 72 of the 165 scripted room commands in the shipped MajorMUD
 * data start in a blinding room. A blind character sees no room either.
 */
export function portalLeftUnseen(
  step: Pick<RouteStep, 'direction'> | undefined,
  state: Pick<CharacterState, 'room' | 'afflictions'> | undefined
): boolean {
  return step?.direction === 'portal' && state !== undefined && seesNoRoom(state);
}

/** Whether a reprint here would name no room: a blinding room, or a blind character. */
export function seesNoRoom(state: Pick<CharacterState, 'room' | 'afflictions'>): boolean {
  return isBlinding(state.room.light) || state.afflictions.blind === 'yes';
}

/**
 * The coalesce key of each bare Enter that asks for the room a step is waiting
 * on: the walk's nudge and the ask for a portal's unprinted landing
 * (`session/landingAsk.ts`). By intent, so two are never queued together.
 *
 * Never by command text: the nudge *is* an empty command, and the queue's own
 * rule is that text-matching de-duplication is what made `megamind-client`
 * exempt every direction from its damper.
 */
export const NUDGE_KEY = 'walk:nudge';

/**
 * Whether the realm named any number for a barrier's pick or bash. See
 * `meetsBarrier`, which reads it.
 */
export function barrierStated(need: Requirement | null | undefined): boolean {
  return need?.pickDifficulty !== undefined || need?.bashDifficulty !== undefined;
}

/**
 * Whether a skill is worth spending a command against a barrier's number.
 *
 * `stated` is whether the realm named *any* number for this barrier: when it
 * named none it asks for no skill, which is the plain `Door` the router
 * already priced as ordinary. When it named one for the other channel only —
 * `Key: 2126 [or 157 picklocks]` says nothing about strength — this channel is
 * closed rather than free, because the realm has been specific.
 *
 * `0` is the realm's `any`: whoever leans on it gets through.
 *
 * An unknown skill never meets a stated number. That is the same direction
 * every threshold in this client takes — unknown is not plenty — and here it
 * is also the cheap one: the stat sheet is one `st` away.
 */
export function meetsBarrier(
  need: number | undefined,
  skill: number | null,
  margin: number,
  stated: boolean
): boolean {
  if (!stated) return true;
  if (need === undefined) return false;
  if (need <= 0) return true;
  return skill !== null && skill >= need - margin;
}

/**
 * Whether a lock-pick is worth a command: `meetsBarrier` for picklocks, and
 * never on 0, which `Door.TryPickLock` fails whatever the door
 * (`Picklocks > 0 ? Picklocks + picklocksRequired : 0`).
 */
export function canPick(
  need: number | undefined,
  picklocks: number | null,
  margin: number,
  stated: boolean
): boolean {
  return holdsPicklocks(picklocks) === true && meetsBarrier(need, picklocks, margin, stated);
}

/**
 * Whether the stat sheet says this character can pick a lock at all: any
 * figure above 0. The sheet prints the same `Player.Picklocks` that
 * `Door.TryPickLock` tests (`Player.cs:7099`, `Door.cs:138`), so class, race
 * and gear are already in it. Null before a sheet (todo 50).
 */
export function holdsPicklocks(picklocks: number | null): boolean | null {
  return picklocks === null ? null : picklocks > 0;
}

/**
 * Whether a bash costs more health than this character has to spend.
 *
 * Every bash, hit or miss, costs 0 to 3 hit points (`Door.TryBashDoor`:
 * `You take 1 damage for bashing the gate!`). `restBelow` is the figure that
 * already says *this character does not travel below this*, and forcing a
 * door is travelling, so it is the same line. A pick costs no health and is
 * never gated by it.
 *
 * Unknown never refuses, the rule every threshold here follows: a null
 * maximum is absence, not a low number.
 */
export function tooHurtToBash(vitals: Vitals, restBelow: number): boolean {
  if (restBelow <= 0) return false;
  const { hp, hpMax } = vitals;
  if (hp === null || hpMax === null || hpMax <= 0) return false;
  return hp / hpMax < restBelow;
}

/**
 * The chance one `disarm trap <dir>` holds, from the sheet's `Traps:`, or null
 * when nobody has read it. `TrapExit.TryDisarm` and `SpellTrapExit.TryDisarm`
 * both succeed when `Traps >= rand(1,100)`, so the figure is the percentage;
 * a sheet of 0 never succeeds and one past 100 always does.
 */
export function disarmOdds(traps: number | null): number | null {
  if (traps === null) return null;
  return Math.min(100, Math.max(0, traps)) / 100;
}

/**
 * Whether disarming a trap costs less hurt than walking into it, for a way
 * `walkers` characters will walk (this one and the party behind it).
 *
 * A failed disarm fires the trap at the disarmer for its full damage, which is
 * what walking into it costs (`TrapExit.cs:104-120`), and leaves the trap
 * armed. Trying until it holds therefore costs `damage × (1 − p) / p` on
 * average, against `damage × walkers` for everyone walking through, so it is
 * worth it when `(1 − p) / p < walkers`: above 50 Traps alone, above 25 with
 * two behind. The odds are the same every try, so a try worth making is worth
 * making again; `disarmDoubt` bounds the count.
 */
export function disarmWorth(odds: number | null, walkers: number): boolean {
  if (odds === null || odds <= 0) return false;
  return (1 - odds) / odds < Math.max(1, walkers);
}

/**
 * Whether to pull a lever before trying its way rather than after being
 * refused there. `extra` is what turning off for the lever adds over walking
 * straight to the way; `round` is the walk from the way to the lever and back
 * plus the refusal. Shut, pulling first saves `round − extra`; open, it wastes
 * `extra`, since a lever pulled on an open way does nothing
 * (`HiddenExit.PerformAction`). `openChance` is how likely open is.
 */
export function pullFirstPays(extra: number, round: number, openChance: number): boolean {
  return openChance * extra <= (1 - openChance) * (round - extra);
}

/**
 * Where a walk turns off for a lever before reaching its way: `at` is the step
 * it turns off at and `door` the step through the way, both indexes into the
 * route's steps (`navigation/leverTurn.ts`, `Levers`).
 */
export interface LeverTurn {
  at: number;
  door: number;
}

/**
 * The hit points to have before walking into a trap of up to `damage`: that
 * and `reserve` left after it, or a full bar where the two come to more.
 */
export function trapFloor(damage: number, hpMax: number, reserve: number): number {
  return Math.min(hpMax, Math.ceil(damage + reserve));
}

/**
 * What a trap is expected to take from each of the `walkers` going through:
 * its damage walked into, or where a disarm costs less (`disarmWorth`), the
 * failed disarms before one holds, shared among them. Null damage stays null.
 */
export function trapHurt(damage: number | null, odds: number | null, walkers = 1): number | null {
  if (damage === null) return null;
  if (!disarmWorth(odds, walkers) || odds === null) return damage;
  return Math.round((damage * (1 - odds)) / odds / Math.max(1, walkers));
}

/**
 * How many failed disarms in a row make the sheet's figure the likelier thing
 * to be wrong: the count `odds` fails that often with a chance under `doubt`.
 * Past it the walk goes through on the trap hold's terms and says so.
 */
export function disarmTries(odds: number, doubt: number): number {
  if (odds >= 1) return 1;
  return Math.max(1, Math.ceil(Math.log(doubt) / Math.log(1 - odds)));
}
