/**
 * The walk's two ports, beneath `Walker` and the three units it asks (todo
 * 740), so no unit imports the walker: what the walk asks of the session
 * (`WalkerEvents`, implemented in `SessionManager`'s constructor), and what
 * the units ask of the walk in flight (`WalkInFlight`, answered by `Walker`).
 * Each unit is handed the `Pick` of either that it calls. The why is
 * `mudengine-automation` › `parts/walking.md`.
 */
import type { LeverTurn, WalkKind, WalkerProgress } from '../../../shared/walk';
import type { CharacterState } from '../../../shared/character';
import type { MobWaited } from '../../../shared/mobRules';
import type { BarrierJob, HandAsk } from '../../../shared/barrierHands';
import type { Intent } from '../CommandQueue';
import type { RereadState } from '../RoomReread';
import type { DecisionKind, NoticeSink } from '../../../shared/decisionSettings';
import type {
  Direction,
  Landing,
  RemoteLever,
  RoomId,
  Route,
  RouteStep,
  WorldSpell
} from '../../../shared/world';

/**
 * A way as the walk remembers it, `from|direction`: the room it is left from
 * and the exit, since each side of a door or a trapped way is its own exit.
 */
export const wayOf = (step: Pick<RouteStep, 'from' | 'direction'>): string =>
  `${step.from}|${step.direction}`;

/** What the walk opened: a door shuts both sides at once, a hidden exit only its own. */
export type OpenedKind = 'door' | 'hidden';

/** The step may go, waits a beat for a `wear` or a listing to show, or ends the walk; the last two say why. */
export type PassageAhead = { kind: 'go' } | { kind: 'wait' | 'stop'; why: string };

export interface WalkerEvents {
  /** The session's figure for the realm's speed (`RealmSpeed`), which sets the rounds a run steps between. */
  realmSpeed?(): number;
  notice?: NoticeSink;
  /** Progress changed, so the renderer can redraw. */
  progress?(progress: WalkerProgress): void;
  /**
   * The walk finished, one way or the other.
   *
   * For whoever is walking *because of* something else — a loop deciding where
   * to go next. The walker itself knows nothing about loops, which is what
   * keeps a plain walk a plain walk.
   */
  ended?(arrived: boolean, reason: string | null): void;
  /**
   * A step is about to be sent. The tracker cannot model a `Text:` exit as
   * movement from the command alone, and the walker planned it off a realm
   * edge — so the direction is handed over before the command goes out.
   */
  /**
   * A step's command is about to go out. `direction` is `'portal'` for a
   * scripted teleport, whose arriving room is resolved by the coordinates in
   * `to` rather than by an exit — which is why the destination rides along.
   */
  stepping?(command: string, direction: Direction | 'portal', to: RoomId, landing?: Landing): void;
  /**
   * Nobody knows where the character is, and the step that lost it was a
   * draw, a portal or a chance (`Landings`), or a fight or another mover's
   * step ended there (`Holds.placed`). The landing can be other than
   * the world database says: orohost's `dig grave` lands in one of 44 rooms
   * named Musty Grottos, not the one spell 5078 names. True when the ask
   * went out; false where the realm has no locate word or the queue refused
   * it, so the walk stops as it would without asking.
   *
   * `LoopEvents.locate`'s twin and for the same reason — the realm answers
   * `rm` with exact coordinates — but it is armed by a much narrower fact.
   * **A scatter maze can be built so that nothing but asking will do**: no
   * signature among the Warped Asylum's twenty-four landing rooms is unique
   * (they fall into seven groups of two to four), so name and printed exits
   * together settle nothing, and the ladder is right to refuse. One command
   * turns a walk that would have stopped *ambiguous* into one that carries on.
   */
  locate?(): boolean;
  /**
   * What the character has to see by, when the next step goes somewhere dark.
   *
   * Asked rather than worked out here, for the reason `holdAt` is: answering it
   * needs the realm's item table to know which of the things in the pack is a
   * light at all, and the walker holds a route and a queue and deliberately not
   * the world. Absent, nothing is claimed and nothing is said.
   *
   * `spent` is the one worth interrupting for: the server treats a
   * zero-charge light as **absent** — `use glowing pearl` answers `You don't
   * have glowing pearl.` (measured live, 2026-08-27) — so a pearl reading
   * `(Readied/0)` is a stick. Note there is no `lit`: nothing on the wire says
   * whether a carried light is currently burning, and inventing that
   * distinction would be the reassuring guess.
   */
  lightSource?(state: CharacterState): { state: 'spent' | 'carried' | 'none'; name: string | null };
  /**
   * A step is about to be sent into `ahead`, and anything that must precede
   * it — a light, since 2026-09-03 — goes on the queue now, in the same band,
   * so it reaches the wire first.
   *
   * Asked here rather than worked out in the walker for `lightSource`'s
   * reason: the answer needs the pack's lights and the race's night vision,
   * and the walker holds a route and a queue. `light` is the destination's
   * recorded level, undefined for a room the realm records none for.
   */
  beforeStep?(ahead: { name: string; light: number | undefined }, state: CharacterState): void;
  /**
   * A step is about to be sent into `to`, and the ward the room wants goes
   * on the queue now, in the same band, so it reaches the wire first (todo
   * 105) — the waterskin before the desert. Asked of the session for
   * `beforeStep`'s reason: the answer needs the realm's spell and item
   * tables and the pack.
   */
  wardFor?(to: RoomId, state: CharacterState): void;
  /**
   * Whether the step at the head of `steps` may go into a timed passage the
   * rest of the walk outlasts, whose stopper has to be seen worn first
   * (Cretin drowned on the way to the Ice Jewel Cave, 2026-12-24).
   */
  passageAhead?(steps: readonly RouteStep[], state: CharacterState): PassageAhead;
  /** What takes health in the room the character stands in, named, or null (`RoomHazards.hurtsHere`). */
  roomHurts?(state: CharacterState): string | null;
  /**
   * Whether auto-combat will actually fight here (`AutoCombat.wouldFight`),
   * where the switches say only what could. A declined journey reads on and
   * fights nothing. See `Holds.canEndAFight`.
   */
  willFight?(): boolean;
  /**
   * Whether auto-combat is switched on for this session (`SessionSwitches`):
   * off, a walk is a run. Absent, off: a walk built with no session (a test,
   * a harness) has no auto-combat to fight with.
   */
  combatOn?(): boolean;
  /** Whether the session's escape is in flight or cooling down; the walk holds for it. */
  escaping?(): boolean;
  /**
   * Whether a light would be readied for the room the character is standing in
   * — asked before the walk gives up on a room it cannot read.
   *
   * A blinding room prints no block at all, so the client cannot place it and
   * the walk used to stop there. `AutoLight` answers exactly that case one
   * statement later (`SessionManager.onCharacter` runs the walker first), and
   * measured live on 2026-09-15 the torch was lit 1ms after the walk had
   * already ended and the room was readable 145ms after that. So the question
   * is asked of the module that will do it, and the walk waits instead.
   *
   * Absent, or false — auto-light off, nothing usable in the pack, an escape
   * in flight — and the walk stops exactly as it did, which is what keeps a
   * refusal loud.
   */
  lightComing?(state: CharacterState): boolean;
  /** The spells about to be cast on this character, by its book or an item's use (`LightBlessing`). */
  blessingsDue?(state: CharacterState): readonly WorldSpell[];
  /**
   * Whether this character, leading, waits for its party: in front of a
   * portal, where `next` is one, until it has caught up (`PortalArrivals`), on
   * the far side until it rejoins (`PartyRegroup`, todo 839; each owns its
   * bound), or on a trip while the party waits for a member (`PartyWait`).
   */
  regrouping?(state: CharacterState, next?: RouteStep): boolean;
  /** `PartyRegroup`'s wait alone, where the timed spell here leaves time for it: the one party hold `moveOnly` keeps. */
  regroupingUnderSpell?(state: CharacterState): boolean;
  /** Leading, the members here whose class can sneak (`sneakersHere`), whom a step after a fight waits for. */
  sneakersHere?(state: CharacterState): string[];
  /** Whether sneaking is given up while the pack holds a heavy Stealth loss (`SneakGiveUp`). */
  sneakGivenUp?(state: CharacterState): boolean;
  /** Whether monsters after the character in the room it left are about to be listed here (`MonstersFollowing`). */
  monstersFollowing?(state: CharacterState): boolean;
  /**
   * The name to type for the key an exit demands, when this character is
   * carrying it — and null when it is not, or when the realm cannot name the
   * row.
   *
   * The walker holds a route and no realm and no pack, so both halves are
   * asked of the session, which owns the world data and the character. It
   * answers with a **name** rather than a row id because the command is
   * `use <item> <direction>` and the last word is the exit
   * (`UseCommand.cs` takes `splitcommand[length - 1]` as the exit name), so
   * what goes on the wire is the realm's own spelling of the item.
   */
  keyToUse?(keyId: number): string | null;
  /**
   * The key `keyToUse` named had no effect at the door. True when that rules
   * the row out for a shared name on the ring (`KeyDoubts`), so the next plan
   * goes round the door or fetches the key.
   */
  keyRefused?(keyId: number, name: string): boolean;
  /**
   * Leading, sends a party member at the way ahead (`PartyHands`, todo 86):
   * `@disarm`, `@pick` or `@bash` to a mudengine member, `@do` with the
   * command to another client. False when nothing went. The answer comes back
   * through `Walker.handAnswered`; the ask ends there or at `withdraw`.
   */
  askHand?(name: string, job: BarrierJob, direction: Direction): HandAsk | false;
  /**
   * Whether to hold the next step a moment: the room just confirmed holds
   * something worth stopping for (a loop's auto-combat answers this). The
   * walker re-asks on a short timer and proceeds when the answer turns false
   * or the patience runs out, so a monster nothing will engage cannot pin a
   * walk forever.
   */
  holdAt?(state: CharacterState): boolean;
  /**
   * The monster here that auto-combat holds back for its row's wait, and the
   * wait (`AutoCombat.waitingOn`), or null. The walk stands beside it until
   * the wait is met, resting if `automation.health` rests, and the quarry
   * beat then holds for the fight.
   */
  waitingOn?(state: CharacterState): MobWaited | null;
  /**
   * Whether the spells a `spell-onset` names hold the character in place, off
   * the realm's own rows — `true`, `false`, or `null` where the realm cannot
   * say: no candidate named, a name it lacks, a row with no ability data. Only
   * `null` leaves the walk to read the sequence (see `Holds.onsetAnsweredStep`); a
   * `true` has already reached it as the tracker's flag.
   */
  spellsHold?(spells: readonly string[]): boolean | null;
  /**
   * Whether only the walk acts in this room: under a timed spell the way in
   * put on it, the underwater passage (todo 104), on a lap's run leg, or on a
   * walk back for a member who asked (`Travel.movesOnly`). Inside one the walk
   * moves and does nothing else but regroup (`regroupingUnderSpell`): no hold
   * for health, a trap, a rest or a quarry, and a fight that finds the
   * character there is walked out of rather than waited out. The health hold and the trap hold apply at the
   * mouth, which is the step *into* it, and never inside. Absent, nothing
   * is claimed and every hold applies.
   */
  moveOnly?(state: CharacterState): boolean;
  /**
   * The character as it is *now*, for a question asked on a timer.
   *
   * `holdAt` is asked again when the beat expires, and the state captured when
   * the hold began is by then a second and a half old — the monster may be
   * dead, or the fight may have started. Absent, the stale state is used, which
   * is what every existing caller had.
   */
  stateNow?(): CharacterState;
  /**
   * The server refused a step the realm data promised — the `no exit` shape,
   * not a closed door. The edge is named so the session can stop planning
   * through it. A room command's own check (todo 65) is `checked` (level,
   * class, item: for the session) or `for-now` (a room to empty, a roll: kept
   * out of only for a while).
   */
  refused?(
    from: RoomId,
    direction: Direction | 'portal',
    why: 'missing' | 'shut' | 'checked' | 'for-now'
  ): void;
  /**
   * What has become of the Enter sent after `There is no exit in that
   * direction!`, which the session sends before the walk hears the refusal
   * (`RefusalLook`). Absent, the refusal is acted on as it comes.
   */
  refusalLook?(): RereadState;
  /**
   * Whether a way refused `for-now` is still kept out of: the session's one
   * window (`Errands.noteRefused`), which a reconnect clears.
   */
  keptOutForNow?(from: RoomId, direction: Direction | 'portal'): boolean;
  /**
   * The walk opened a way at `at`: a door it unlocked or bashed open, a hidden
   * exit its search found, or a way whose levers it pulled. Each starts the
   * server's close timer (todo 62).
   */
  opened?(from: RoomId, direction: Direction, kind: OpenedKind, at: number): void;
  /**
   * A walk has been started, and this is where it is going.
   *
   * Raised here rather than at the IPC handler because this is the one funnel
   * every walk goes through — a route the player chose in the palette, and a
   * loop's own leg to its next stop, which never reaches an IPC handler at all.
   * Recording at the handler would have kept the palette's destinations and
   * silently missed every loop start point, which is half of what the recent
   * list is for.
   *
   * *Started*, not arrived: the destination is what the player asked for, and a
   * route that failed half way is the one they are most likely to ask for
   * again. The walker knows the room and its name off the last step and
   * deliberately not what is done with them.
   */
  destination?(room: RoomId, name: string): void;
  /**
   * How many moves this client has sent that the server has not answered yet.
   *
   * The tracker owns that queue (`CharacterTracker.pendingMoves`) because it
   * counts every move, not only the walker's — a typed direction, a party
   * follow, a leg the last walk had already sent when combat stopped it. The
   * walker needs the count for two decisions it cannot make from its own
   * route: whether the room on the books is one the character has left, and
   * whether a refusal off the wire is the answer to *this* step.
   *
   * Absent, nothing is claimed: the count reads as "only this step", which is
   * the behaviour before it existed.
   */
  pendingMoves?(): number;
  /**
   * Whether a `rest` is on the wire with its answer still to come.
   *
   * *One step outstanding* is already a property of the wire this walker
   * refuses to send across (`pendingMoves`); a rest outstanding is the same
   * kind of fact and gets the same treatment (todo 14). `Recovery.restInFlight`
   * is the window — opened when `rest` goes out, closed the instant
   * `(Resting)` arrives or `tuning.rest.askedMs` expires.
   *
   * Absent, nothing is claimed and no step waits, which is the behaviour
   * before it existed.
   */
  restInFlight?(): boolean;
  /**
   * Whether the room read after a kill is still to be answered, or a `get` is
   * still queued (todo 814, `AutoLoot.floorInFlight`): items drop unannounced,
   * so the loot takes them off that reprint, and a step sent ahead of a take
   * puts the `get` in the next room. The same kind of fact again, bounded by
   * the read's and the take's own expiry.
   * Absent, no step waits.
   */
  floorInFlight?(): boolean;
  /**
   * Whether the realm's teleport would go now but for a move on the wire
   * (`FleeGoto.due`). The step waits a beat, so the teleport is weighed with
   * no move unanswered; sent first, it held the teleport on every line of a
   * run with auto-combat off (yang, 2026-12-16). Absent, no step waits.
   */
  teleportDue?(state: CharacterState): boolean;
  /**
   * Whether the character is on the ground (`Grounded.down`, todo 764). The
   * step's clock runs on a timer, and a character down is handed no state and
   * refused every step (`MoveCommand`). **Only `false` is standing**: absent,
   * the walk nudges nothing, since a construction that never said the
   * character is up has not said it may be asked to answer.
   */
  onTheGround?(): boolean;
  /**
   * A fresh route from where the character is *now* to where it was going.
   *
   * Asked when a fight the route stood still for is over and the character is
   * no longer standing where the held step starts — it killed the thing in
   * the next room, or ran, or was followed somewhere. **It replans; it never
   * resumes**, which is the rule `LoopRunner` already follows after every one
   * of its own interruptions and the one `Walker` follows after any failure:
   * the steps ahead were planned from a room the character may have left, and
   * walking them from here sends directions from somewhere it is not.
   *
   * Asked rather than worked out here for `holdAt`'s reason — the answer needs
   * the realm graph, the character's purse and the edges the server has
   * refused this session, and the walker holds a route and a queue and
   * deliberately not the world. Absent, a character that moved during a fight
   * stops the walk as it always did, which is the behaviour before this
   * existed.
   *
   * Returns the route, or the reason there is none — reported as the reason
   * the walk stopped, because a journey that cannot be re-planned is over.
   *
   * `kind` is the walk's own `start` option, handed back so a lap's leg is
   * re-planned by distance and a trip round a room run from, as each was
   * first planned. `without` is a way left out, to ask whether there is
   * another (`ChanceWays`: a chance way that is the only way is tried until
   * it lands).
   */
  replan?(to: RoomId, kind: WalkKind, without?: WayLeftOut): Route | string;
  /**
   * The items a way's try took (the shovel broke), fetched again and the
   * journey to `to` walked after (`Travel.collectThenWalk`), for a walk of
   * this `kind`, cut before `stopsBefore` where the walk is (`shortPlans`
   * states it). Whether the fetch started; absent or false, the walk plans on
   * from where it stands.
   */
  fetchAgain?(items: readonly number[], to: RoomId, kind: WalkKind, stopsBefore?: RoomId): boolean;
  /**
   * Every lever the realm says opens this exit, and where each is pulled.
   *
   * Asked rather than worked out here for `replan`'s reason: the answer is an
   * index over every room in the realm and the walker holds a route and a
   * queue and deliberately not the world. Absent, or empty, means the realm
   * names nothing that opens this — which is every exit but 225 of them.
   */
  leversFor?(from: RoomId, direction: Direction): readonly RemoteLever[];
  /**
   * A route between two rooms neither of which is where the character is
   * standing.
   *
   * `replan` answers *from here*, which is every question a walk asks except
   * one: whether a **set** of levers in several rooms can be walked at all.
   * That is all or nothing — pulling some of them spends commands on a passage
   * that stays shut, which is `buildRealm`'s own reason for refusing to write
   * a half-matched `actions` list — so the whole run is checked before the
   * first lever, and legs two onwards start somewhere the character is not yet.
   *
   * Absent means the run cannot be checked, and an unchecked all-or-nothing
   * journey is not one to start. `kind` as for `replan`.
   */
  routeBetween?(from: RoomId, to: RoomId, kind: WalkKind): Route | string;
  /**
   * Where a walk of `steps` turns off for a lever before the way it opens,
   * rather than being refused there first (`navigation/leverTurn.ts`). Asked
   * once per route; absent or empty, every lever is fetched from its way.
   */
  leverTurns?(steps: readonly RouteStep[], kind: WalkKind): readonly LeverTurn[];
}

/** One way a replan leaves out: the step from `from` by `direction`. */
export interface WayLeftOut {
  from: RoomId;
  direction: Direction | 'portal';
}

/** The walk in flight, as the units `Walker` asks see it. */
export interface WalkInFlight {
  /** Whether a route is being walked; a timer that wakes to anything else decides nothing. */
  walking(): boolean;
  /** This walk's silence: a loop's leg is narrated by the loop. */
  quiet(): boolean;
  /** The step in flight, or undefined. */
  step(): RouteStep | undefined;
  /** The route being walked and the index of the step in flight, or null. */
  plan(): { steps: readonly RouteStep[]; index: number } | null;
  publish(): void;
  stop(reason: string, decision?: DecisionKind): void;
  /** The step again, behind what was just answered or queued ahead of it. */
  stepAgain(): void;
  /** The step again unless a hold (a fight, health, a rest) takes the walk first. */
  stepWhenFree(): void;
  /** What this walk is for, which its re-plans are planned as. */
  kind(): WalkKind;
  /** The journey's last step: where a detour comes back to. */
  destination(): RouteStep | undefined;
  /**
   * `route` in place of the plan, at a fresh step, and carried on from there.
   * `ahead` is queued after the old plan's unsent commands are dropped and
   * before the first step: the levers pulled where the route begins.
   */
  detour(route: Route, state: CharacterState, ahead?: () => void): void;
}

/** Which queued intents a cancel keeps. */
export type IntentFilter = (intent: Pick<Intent, 'coalesceKey' | 'priority'>) => boolean;

/**
 * The prefix of a lever command's coalescing key, new for every pull so none
 * joins another (`Levers.pull`). The fight hold's cancel spares it: a lever
 * moves nobody, and one dropped leaves the gate shut (2026-10-07, the
 * labyrinth's three).
 */
export const LEVER_PULL = 'lever-pull:';
export const isLeverPull: IntentFilter = (intent) =>
  intent.coalesceKey?.startsWith(LEVER_PULL) === true;

/** The walk's own commands: everything it queues goes in the `movement` band. */
export const isWalkCommand: IntentFilter = (intent) => intent.priority === 'movement';

/** A step, or an attempt on its way, still in the queue; a lever pull moves nobody. */
export const isQueuedStep: IntentFilter = (intent) => isWalkCommand(intent) && !isLeverPull(intent);
