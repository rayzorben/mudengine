/**
 * A* over the room graph, and what an edge costs a traveller.
 *
 * Ported from `mudengine/src/engine/path.coffee` with two changes: every
 * instruction kind priced, where the original knew seven and treated the rest
 * as free (a `Text:` exit is a command, not a direction), and a real priority
 * queue, where it re-sorted the open list every iteration — O(n² log n) over
 * 55,806 rooms. Reads the realm as a `RoomIndex`, never as `WorldGraph` or
 * `Catalogue`; the graph keeps a one-line delegation per public method. The
 * decisions the prices encode: `mudengine-world` › `parts/routing.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { describeObstacle, leverOpening } from './obstacle';
import { healthShare } from './healthShare';
import { exitGates, gateRequirement, tollCharge } from './navigation/exitGates';
import { familyOpens, searchCost, standingRequirement } from './navigation/exitFamily';
import { sweep, type SweepRooms, type SweepRules } from './navigation/sweep';
import { CostHeap } from './navigation/costHeap';
import { AskMemo, MoveAnswers, RoomAnswers } from './navigation/askMemo';
import { flatRealm, GoalMoves, type FlatRealm } from './navigation/flatRealm';
import { passageHazards, wearableStoppers } from './navigation/passages';
import { crossedBriefly, hurts, hurtsWithout, roomsEntered } from './navigation/stoppers';
import { hitWalls } from './navigation/castChain';
import { RealmJoins } from './RealmJoins';
import { TravellerKept } from './travellerKept';
import { dangerPenalty, pastUnseen, roomRisk, runBesidePass, stepIsDeadly } from './roomRisk';
import { hazardKindOf } from '../../shared/hazardKind';
import type { PortalExit, RoomIndex } from './RoomIndex';
import { listedAbilityName } from '../../shared/abilities';
import type { Alignment } from '../../shared/alignment';
import type { RealmFamily } from '../../shared/realm';
import { equipBlock, UNKNOWN_WEARER, type Wearer } from '../../shared/gear';
import {
  judge,
  judgeWalking,
  packHolds,
  type Gate,
  type GateKind,
  type PackAnswer,
  type Verdict
} from '../../shared/gates';
import { gateWords } from '../../shared/gateWords';
import { disarmOdds, trapHurt } from '../../shared/walk';
import { routePrices, type RoutePrices } from '../../shared/walkChoices';
import { DEFAULT_SUPPLIES } from '../../shared/packConfig';
import {
  deadlyAlong,
  describeBlock,
  unrouted,
  DIRECTION_COMMAND,
  edgeKey,
  hazardAvoided,
  hazardCarried,
  hazardStoppers,
  wardsCarried,
  packWith,
  itemsDemanded,
  landingShares,
  leverRooms,
  openableHere,
  phraseKey,
  roomId,
  sameLanding,
  wardsUpCarrying,
  type Direction,
  type Landing,
  type RemoteLever,
  type CommandHit,
  type Requirement,
  type RoomId,
  type Route,
  type RouteBlock,
  type RouteHazard,
  type RouteInvocation,
  type RouteScatter,
  type RouteStep,
  type SpellHazard,
  type WorldExit,
  type WorldRoom
} from '../../shared/world';
import { isVortexOrPlane } from '../../shared/portals';
import type { SpellWard } from '../../shared/spellWard';
import type { SysGoWay } from '../../shared/sysGo';
import { SysGoWays, withoutSaved, withoutTowns } from './navigation/sysGoWays';
import { closedWay } from './navigation/closedWay';
import {
  isPinned,
  linksOf,
  pinnedPrice,
  pinnedRealmOf,
  spellsUnjudged,
  type Edge,
  type PinnedEdge,
  type PinnedRealm
} from './navigation/pinnedWays';

/** What the traveller can and cannot do, for edge evaluation. */
export interface Traveller {
  /**
   * Edges the live server refused this session, as `from|direction`.
   *
   * The realm data promised them and the wire said no — 1/615 s is the
   * measured case. Priced as a wall rather than pruned, the same shape as an
   * unbashable door: still walkable when there is no other way, never
   * preferred while there is. Session-scoped by the caller, deliberately —
   * the permanent record (`WorldMemory`) observes and never reaches the
   * pathfinder, and a server restart may open what this session saw shut.
   */
  refused?: ReadonlySet<string>;
  /**
   * Edges along the routes this character prefers, as `from|to` room ids,
   * both ways.
   *
   * A route saved from the loop builder (`Loop.prefer`) is the player saying
   * *this is the way*, and a step along one costs
   * `tuning.world.preferredStepCost` of an ordinary step — so the router
   * follows a saved route wherever it can and leaves it only for a way
   * shorter by more than the discount. Derived once per session from the
   * character's own loops (`Errands.preferredEdges`), and absent from
   * the builder's own drafts, which plan plainly so the way drawn is the way
   * the reduction reproduces.
   */
  preferred?: ReadonlySet<string>;
  level?: number | null;
  /** Copper farthings the walk pays tolls and fares from: carried and banked for a player's walk, carried for a lap or errand. */
  wealth?: number | null;
  /**
   * Copper farthings carried. A toll it covers costs nothing past the step;
   * one only the bank covers keeps its price, since the walk stops to draw it.
   */
  purse?: number | null;
  /** The most a fare may be, for a walk nobody is asked about (`GateFacts.fareCeiling`). */
  fareCeiling?: number | null;
  /**
   * The `Items` row ids the pack holds, for a keyed door and an item gate.
   *
   * One field because the two instructions ask one question — *is this thing
   * in the pack* — and the server answers both by walking
   * `Inventory.ItemStacks`. Filled by `Errands.travellerNow` from the
   * `i` listing, joined name-to-id through the realm's item index and **only
   * where the name resolves to exactly one row**: twenty of the shipped
   * realm's 1,915 item names are shared by two or more ids (four of them
   * keys — `iron key` is three), and a pack that guessed which one it was
   * holding would open a door on a coin toss.
   *
   * Absent, or a name the realm cannot place, is *nobody has said* — never
   * *not carried*.
   */
  keys?: number[];
  /** Rows a shared listed name may be (`Inventory.maybeRows`); a door keyed to one is tried. */
  maybeKeys?: readonly number[];
  /**
   * The `Items` rows in the pack whose uses the wire said are gone: a look's
   * `Uses remaining: 0`, `There are no more uses in X.`, or the last use
   * counted down (`ItemCharges.spent`). A way that uses one is a wall
   * (`Router.usesSpent`). A count nobody has read is not here: unknown is
   * planned as it was, and the look that reads it follows the pack listing.
   */
  usedUp?: readonly number[];
  /**
   * Whether an `i` listing has ever landed, so `keys` above means *this is
   * what is carried* rather than *nobody has looked*.
   *
   * The two are one field's worth of difference and the whole of whether a
   * missing item may be treated as a wall: 157 of the shipped realm's exits
   * want a `rope and grapple`, and shutting all of them against a character
   * whose pack has never been listed is the class gate's failure in the
   * opposite direction. `CharacterState.inventory.listedAt` is the fact; `i`
   * is in the default entry probe, so it is true within a second of entering
   * the realm on any ordinary configuration.
   */
  packKnown?: boolean;
  /**
   * What `abil` said this character's ability sums are, for a scripted way
   * through gated on one.
   *
   * The counters are the only guard on a room script the client holds a
   * matching fact for, and they are stated outright — so a portal this
   * character fails is refused rather than discouraged (`edgePenalty`), and
   * one nobody has read a listing for is priced exactly as it was. Null or
   * absent is *nobody has said*: `AbilitySums` in everything but the import,
   * which stays out of `src/shared/world.ts` so the realm types keep no
   * dependency on the character's.
   */
  counters?: {
    sums: Readonly<Record<number, number>>;
    complete: boolean;
    stock?: boolean;
  } | null;
  /**
   * The spells the server has stated up on this character with a countdown
   * still running (todo 105) — a room spell one of them stops is priced as a
   * plain step (`hazardAvoided`). Only a *stated* clock: a bless recorded
   * without one may have lapsed, and pricing on it is the guess the spell
   * half of `hazardAvoided` refused for a year. Absent is nobody has said.
   */
  spellsUp?: readonly number[];
  /**
   * Whether `Wards` uses a carried ward before the step into its room: the
   * room hazard then prices a ward an item in the pack casts as up
   * (`wardsUpCarrying`), on the walk and on the lap's worker alike. The
   * route's list of hazards still names the spell and what settles it.
   */
  usesWards?: boolean;
  /**
   * What the worn gear negates (`wardOf`): a room spell in it is no hazard
   * at all (`hazardOf`). Absent is nothing negated.
   */
  ward?: SpellWard;
  /** Picklocks, for a door the realm lets that skill open: leading, the party's best (`partyFigure`). */
  pickSkill?: number | null;
  /** Strength, for the same doors — the realm accepts either. Leading, the party's best. */
  strength?: number | null;
  /**
   * This character's own Picklocks and Strength, for the door block's *you
   * have*, where the two above are the party's. Absent is those two.
   */
  own?: { picklocks: number | null; strength: number | null };
  /** Traps, for a trapped way this character or a member may disarm first (`trapHurt`). Absent is nobody has said. */
  trapSkill?: number | null;
  /** How many walk a trapped way: the party leading, else one (`walkersThrough`). Absent is one. */
  trapWalkers?: number;
  /**
   * The levels of the members walking behind this character, leading; null
   * for one whose level nobody has stated (`walkerLevels`). An exit's level
   * gate is judged on each of them too (`judgeWalking`). Absent is nobody.
   */
  walkers?: readonly (number | null)[];
  /**
   * Which of those two the walker may spend: *Auto-Pick Locks* and *Auto-Bash
   * Doors* (`movement.pickLocks`, `movement.bashDoors`), and the other
   * barrier switches, *Auto-Search Hidden Exits*, *Auto-Pull Levers* and
   * *Auto-Disarm Traps* (`movement.searchHidden`, `pullLevers`, `disarmTraps`).
   * A skill the walker will not use is no way through, however high: planned
   * on it, the walk stops at the lock; a trap it will not disarm is priced as
   * walked into. Absent is all of them, which is every caller that is not a
   * session — the builder's drafts, the tests, a realm read without a
   * character.
   */
  forcing?: { pick: boolean; bash: boolean; search: boolean; levers: boolean; disarm: boolean };
  /**
   * What this traveller's settings price a fight, a lair and another way at
   * (`movement.fightCost` and the rest), handed in per request because the
   * router is the realm's and its characters each have their own. Absent is
   * the shipped figures.
   */
  prices?: RoutePrices;
  /**
   * What one doubling of a counter's price is worth in steps when the client
   * chooses where to buy (`automation.supplies.dearerSteps`). Absent is the shipped figure.
   */
  dearerSteps?: number;
  /** Perception off the sheet, for a hidden exit found by searching (todo 62). Absent is unread. */
  perception?: number | null;
  /**
   * The server's family as the wire stated it (`Vocabulary.family`), for the
   * exit types it loads as plain exits (`familyOpens`). Absent is unread.
   */
  family?: RealmFamily | null;
  /**
   * The realm's `sys go` towns, taken from the room each search starts in
   * (`automation.movement.sysGo`, `shared/sysGo.ts`). Absent is none.
   */
  sysGo?: readonly SysGoWay[];
  /**
   * Doors and hidden exits this session's walk opened, as `from|direction`,
   * still inside the shortest close timer the server runs (`OpenedWays`,
   * todo 62): crossed as plain corridors until then.
   */
  opened?: ReadonlySet<string>;
  /**
   * Rooms this character ran out of for its health a short while ago (todo 73),
   * set on a trip's traveller alone (todo 19): the route goes round one until
   * `movement.avoidRanFromMinutes` has passed, where a way round is survivable, and
   * through it where none is (`roundRanFrom`). Soul ran from a mad wizard,
   * rested to full in the next room and walked back in twice, and died. A
   * route's own ends are let through.
   */
  shunned?: ReadonlySet<RoomId>;
  /**
   * Rooms the player asked a loop to go round (MegaMUD's Avoid This Room,
   * issue 11): gone round as `shunned` is, where a survivable way round
   * exists, and through where none does. Not a room run from, so a route
   * never reports one as `ranFrom`.
   */
  avoided?: ReadonlySet<RoomId>;
  /**
   * Rooms this traveller never walks into, with no way round them or not: the
   * area search's rooms whose fight is lost or not yet weighed, which it left
   * out and so may not walk through either. Pruned in the route and in
   * `withinSteps` alike, so nothing behind one is reached. Absent walls none.
   */
  walled?: ReadonlySet<RoomId>;
  /**
   * This character's `Classes` row id, for a class-gated exit.
   *
   * The stat sheet prints the realm's own word (`Class: Paladin`) and the
   * exit states a row id, so the join is `WorldGraph.classId` and it happens
   * once, at `Errands.travellerNow`. Null or absent means nobody has
   * read a sheet yet, or the realm names no classes — and an unevaluable gate
   * is discouraged rather than pruned, which is what `edgePenalty` did for
   * every one of them until this existed.
   */
  classId?: number | null;
  /**
   * This character's `Races` row id, for a race-gated exit.
   *
   * The join `classId` describes, one column across: the sheet prints
   * `Race: Kang` and the exit states a row id, so `WorldGraph.raceId` makes
   * it once at `Errands.travellerNow`. Two exits in the shipped realm
   * carry one, which is a small number and exactly the reason it went
   * unevaluated — the cost of an unevaluable gate is not paid where the gates
   * are, it is paid where the character is standing when one of them is on
   * the only short way through.
   */
  raceId?: number | null;
  /**
   * How the realm ranks this character, for an alignment-gated exit.
   *
   * The one fact on this object that does **not** come off the stat sheet:
   * the sheet does not carry a standing and the `who` roster's own row for
   * the character is the only place it appears (`ownAlignment`), so it is
   * null for the first few seconds of every session — which is the ordinary
   * state and must never close a route.
   */
  alignment?: Alignment | null;
  /**
   * What one pass through a room's lair is expected to take from this
   * character, as a share of the health it has *now* — the worst monster
   * that attacks on sight, as many as the lair holds at once, for the rounds
   * spent inside (`lairPassage`). Null where nothing can be weighed: no lair,
   * the sheet unread, a monster the arithmetic cannot price.
   *
   * A pass, not a fight: the room appraisal's cost is what *clearing* the
   * room takes (`menace.perRound × rounds` per monster, where a pass takes
   * `menace.passing`), and priced by that
   * every lair a level-11 character walks past on the way to the Black
   * Mountains is a wall — the route goes round through three maps and a
   * keyed door to save five of them. Walking through costs one round of
   * whatever is awake and hostile; that is what the router asks.
   *
   * A function rather than a table, because the answer depends on the
   * character as they stand and the router only ever asks about the rooms it
   * expands; the session memoises the damage until the character's own
   * figures move (`LairCosts`) and divides by current health at the call.
   * `dangerPenalty` turns the share into route cost.
   */
  danger?: (room: WorldRoom) => number | null;
  /**
   * The chance of dying running past a room's lair with combat off, stepping
   * in from `from` (todo 23, the session's `lairRunner`): the rounds its monsters
   * get in at the walk's pace, followers counted, against the odds book's
   * fight of the lair; for a room with no lair, its wanderers' at their chances
   * (todo 25). Null where the room has neither or a fight has not run;
   * `danger` prices those. `runPenalty` turns it into route cost.
   */
  runDeath?: (room: WorldRoom, from: RoomId) => number | null;
  /**
   * The chance a sneak from `from` keeps a room's lair from seeing the
   * character, which its `danger` is charged less by where the fight has not
   * run (`runDeath` counts the sneak itself). Absent is none.
   */
  unseen?: (room: WorldRoom, from: RoomId) => number;
  /**
   * The same pass in hit points — `danger` before the division. Carried onto
   * the step (`RouteStep.lairDamage`) for the walker's rest before a trap,
   * which needs a reserve in points rather than a share of a bar that was
   * read when the route was planned.
   */
  lairDamage?: (room: WorldRoom) => number | null;
  /**
   * Whether every monster that may meet the character in a room is one the
   * walk is going to fight anyway, at the loop stop it heads for. Such a room
   * is priced as a lap prices it, with no run and no pass: from 6/866 the
   * way to the Marble Stairwell went by `sys go sil` and 60 steps through the
   * Graveyard instead of eight rooms, four of them corridor rooms of the
   * barrow wights and tortured spirits the lap fights anyway (Rayzor,
   * 2026-12-09). The figures still go on the step.
   */
  sought?: (room: WorldRoom) => boolean;
  /**
   * What one pass through a room's **own spell** is expected to take from this
   * character, as a share of the health it has now.
   *
   * The other half of what a room costs, and the half nothing read until todo
   * 01. `Rooms.Spell` is a real spell row for 13,016 of the shipped realm's
   * rooms, 845 of them the Silver River — whose spell stops if you are
   * carrying a boat and otherwise bashes you against the rocks for 10–20. So
   * the price depends on the pack as well as on the bar, which is why this is
   * a function of the session like `danger` rather than a number on a room.
   *
   * Null where nothing can be weighed: no spell, a spell that harms nobody,
   * an unread sheet, or an item in the pack that stops it — the last of which
   * is not *unknown* but *free*, and both price at nothing. `carrying` prices
   * it for that pack in place of the traveller's own (`holding`).
   */
  hazard?: (room: WorldRoom, carrying?: readonly number[]) => number | null;
  /**
   * What this many hit points taken at once are as a share of the health the
   * character has now, for a way whose spell lands once (`hitCost`). Null, or
   * absent, is a bar nobody has read, and the hit is then a wall.
   */
  shareOfHealth?: (points: number) => number | null;
  /**
   * The character's maximum health, set for a lap alone, null unread: its legs
   * are kept while the health moves and price no hit (`lapFunctions`), and
   * what a river crossed briefly takes is weighed on this (`crossedBriefly`).
   */
  fullHealth?: number | null;
  /**
   * Rooms this search may not enter at all.
   *
   * Not a price — the one place in this router where an edge is *pruned* on
   * the traveller's account rather than made expensive. It exists for one
   * question: **is there another way that does not go through these?**
   * `route()` asks it once, with the rooms that priced the best route badly,
   * so *there is no other way* stops being an assertion off a single search
   * and becomes something the client actually looked for.
   *
   * Never set by a caller planning a walk. A route the reader chooses from
   * `Route.otherWay` is a route already planned; nothing re-plans through this.
   */
  avoid?: ReadonlySet<RoomId>;
  /**
   * Edges pruned on the same account, keyed `room|direction` like {@link
   * refused}. A door this traveller cannot force is an obstacle on one edge,
   * and pruning the room beyond it would shut every other way in as well —
   * the way round the Massive Doors still ends in the room behind them.
   */
  avoidEdges?: ReadonlySet<string>;
  /**
   * Phrases (`phraseKey`) no portal this search takes may say: the plan's own
   * portal phrases (`go hole`), set only for the way around them and the walks
   * made for it (`shutPortals`, `navigation/portalRound.ts`), which leaves item
   * landings and `sys go` out itself. Read by `shutPortal`.
   */
  unsaid?: ReadonlySet<string>;
  /**
   * No portal `isVortexOrPlane` reads as one (issue 29): *Do not use vortex or
   * NPP* (`movement.avoidVortex`), and the way around a vortex. Read by `shutPortal`.
   */
  noVortex?: boolean;
  /**
   * Edges of the plan a *different* way is being asked for, as `from|to`
   * room ids — priced `prices.anotherWayPenalty` times over rather than
   * pruned (`Route.another`). Pruning them would refuse every way that shares
   * a bridge with the plan; pricing them lets the search reuse the plan
   * exactly where leaving it costs more than it saves. Never set by a caller
   * planning a walk.
   */
  penalised?: ReadonlySet<string>;
  /**
   * Price every move this traveller can make at one, a chance way at its
   * tries, a passage at the moves its wait would walk, and every wall as no
   * way: the fewest moves (`Route.direct`). Never set planning a walk.
   */
  countsMoves?: boolean;
}

/** What a caller wants beyond the plan itself. */
export interface RouteOptions {
  /**
   * Rooms to go round where another way exists: a loop's `avoid`. Laid on the
   * traveller (`Traveller.avoided`) by `Errands.planFromHere`; the router reads
   * it there.
   */
  avoided?: ReadonlySet<RoomId>;
  /**
   * Whether to look for the alternatives a reader chooses between —
   * `Route.carrying`, one more A* — as the route panel does. A loop's leg and
   * a walk home are walked, not read, and do not pay for it.
   */
  alternatives?: boolean;
  /**
   * With `alternatives`, only the ways the route panel opens on: the way
   * itself and the most direct way. The
   * way round a danger, with items, by an item, a different way, a way through
   * keys and the stoppers' counters are left for a second ask without it
   * (2026-12-11: they were nine tenths of a route read across Paradigm).
   */
  first?: boolean;
  /**
   * Whether a way ending in a random landing is drawn on from a room it lands
   * in (`drawnOut`): the route panel's reads alone, since a walk stops at the
   * jump and is planned again from where it lands.
   */
  drawOn?: boolean;
  /**
   * Only a way cheaper than this is wanted: where none is found, the route is
   * refused without the searches that explain a refusal (the engine's keyed
   * offer, bounded by what it would have to beat).
   */
  within?: number;
  /**
   * Only the fewest moves are wanted, and only where they are fewer than
   * this (`Infinity` for any): the way priced on no danger
   * (`Router.fewestMoves`), refused where there is none. The navigation
   * engine's most direct way through doors asks it (`directOffer`).
   */
  fewest?: number;
  /**
   * Whether to carry the way off the rooms whose spell wants a stopper
   * (`Route.withoutStopper`), for a loop's refused leg to be traced. Set by
   * the loop's planner alone; nothing else pays for the search.
   */
  withoutStopper?: boolean;
  /**
   * Whether a way that arrives is kept with no draw weighed against it
   * (`DrawsNear`): the planner's key probe (`wayHolding`) reads the keys a
   * way wants off its steps, and a draw's steps end where the dice take over,
   * so holding every key the uninvited lower portal at 9/1291 answered for
   * Morukai's rod and the probe found nothing to fetch.
   */
  keepWayFound?: boolean;
  /**
   * The hazards of a way whose stoppers nobody can get: every room casting a
   * spell one of them wants a stopper for is walled for this search
   * (`stopperRooms`), the way's own ends aside. Set by the plan's `dryRound`.
   */
  dryOf?: readonly RouteHazard[];
}

/** Thrown out of a search when `budgeted`'s time is spent; caught there and nowhere else. */
class BudgetSpent extends Error {
  constructor() {
    super('The route budget was spent.');
  }
}

/** How many rooms a search settles between looks at the clock. */
const BUDGET_STRIDE = 256;

/** Handed back for the realm that scatters nobody, so no caller allocates to say "none". */
const EMPTY_COSTS: ReadonlyMap<number, number> = new Map();

/** Why there is no plan between two rooms no path joins. */
const unjoinedBlocks = (): RouteBlock[] => [{ kind: 'unreachable' }];

/** The refusal for two rooms no path joins, gates open or not: what the exhaustive searches said. */
function unjoined(): Route {
  const blocks = unjoinedBlocks();
  return {
    steps: [],
    cost: 0,
    blocked: true,
    reason: blocks.map(describeBlock).join('; '),
    blocks
  };
}

/**
 * This traveller counting moves and nothing else (`countsMoves`), saved routes
 * left out: the fewest moves and a draw's moves (`scatterMoves`).
 */
function countingMoves(traveller: Traveller): Traveller {
  return { ...traveller, preferred: undefined, countsMoves: true };
}

/** One scattering spell: where it draws from, and every door that fires it. */
interface ScatterSpell {
  landing: Landing;
  /** The rooms in the range that the realm actually holds. */
  rooms: RoomId[];
  /** Each room's share of tries, beside `rooms`, summing to one over the rooms held. */
  shares: number[];
  doors: Array<{ at: RoomId; exit: WorldExit | PortalExit }>;
}

/** Every room `spells` may land in. */
function landingsOf(spells: ReadonlyMap<number, ScatterSpell>): Set<RoomId> {
  const landings = new Set<RoomId>();
  for (const spell of spells.values()) for (const id of spell.rooms) landings.add(id);
  return landings;
}

/**
 * The draws a found way passed a door of that might undercut it
 * (`SearchResult.doorsBelow`), solved alone (`scatterCosts`).
 */
interface DrawsNear {
  only: ReadonlySet<number>;
}

/** Whether a search takes draws: none, every one, or only those near a found way. */
type DrawAsk = boolean | DrawsNear;

/** One A* pass: the tree where there was a way, and what it walked past. */
interface SearchResult {
  found: {
    cameFrom: Map<RoomId, { prev: RoomId; exit: Edge }>;
    cost: number;
  } | null;
  /**
   * Whether the sweep reached a room with a scatter door. Only meaningful on a
   * failed pass, where it means *there is a gamble to consider* — and on a
   * failed pass with `useDraws` already on it is simply true again.
   */
  drawsAhead: boolean;
  /**
   * On a pass that arrived without draws, the draws it found a door of,
   * popped or not, that might undercut its way (`doorsBelow`): the vine
   * bridge, reached at 80 against the boat's 104 to the Large Mound.
   */
  doorsBelow: readonly number[];
  /**
   * Whether a room some item teleports into was left **unreached**. Only
   * meaningful on a failed pass, where it is the whole of whether asking again
   * with the pack enabled could possibly help.
   *
   * The reasoning is the one that makes the second search affordable: a failed
   * pass has already exhausted everything the character can reach, so if a
   * landing room is among it then everything beyond that landing was explored
   * too — and an edge into a room the search already settled cannot open a way
   * to a goal it did not find. Re-asking is worth it exactly when some landing
   * sits outside what was reached, which for a random unroutable pair is
   * almost never and for the Catacombs is always.
   */
  landingsAhead: boolean;
  /**
   * Whether a room the pass expanded has an exit demanding an item the
   * traveller does not hold. A* expands every room whose cost so far plus its
   * fewest moves to the goal is under the answer, which is every room on a
   * cheaper way, and holding an item only ever makes its own edges cheaper, so where this
   * is false no keyed way can beat the plan and the engine does not plan one
   * (`Route.keysAhead`): the extra search cost a panel route a fifth again on
   * Paradigm.
   */
  keysAhead: boolean;
}

/**
 * What a door costs to force, graded against the character.
 *
 * The realm states the difficulty a barrier yields to, and in two shapes:
 * `Door [1000 picklocks/strength]` takes either skill, `Key: 2126 [or 157
 * picklocks]` takes only the lock-pick (`any` is 0 in both). A door the
 * character can pick or bash costs nothing beyond its step (the user,
 * 2026-11-03, after Soul walked 80 steps through deep Darkwood to a death
 * rather than cross two plain doors and a toll on the main road's 73). Below the minimum the door is priced as a wall that can
 * still be walked through when there is no other way at all
 * (`tuning.world.wallCost`, never `null`). A character whose sheet nobody has
 * read is priced as if it could not force anything, which is the safe reading.
 *
 * **The two channels are graded separately and the best one wins** (see
 * `forcedDoorCost`). Taking the higher of the two skills against one number
 * credited a warrior's strength against a lock the realm says only picklocks
 * open.
 */
function gradedCost(skill: number | null | undefined, difficulty: number): number {
  if (difficulty <= 0) return 0;
  const ratio = (skill ?? 0) / difficulty;
  if (ratio >= 1) return 0;
  /*
   * Below the minimum the door is a wall, and how far below is a tiebreak on
   * a door's scale, never a second wall's worth of plain steps. Graded as
   * `wall × (1 − ratio)`, a strength-90 character was walked sixty thousand
   * rooms' worth of corridor to avoid a 251 door in favour of a 100 one,
   * neither of which it could force: the grade, not the wall, had become the
   * objective.
   */
  const { wallCost, wallTiebreak } = tuning().world;
  return wallCost + wallTiebreak + Math.round(wallTiebreak * (1 - ratio));
}

function forcedDoorCost(requirement: Requirement, traveller: Traveller): number {
  const { pickDifficulty, bashDifficulty } = requirement;
  // Neither stated: the realm asks for no skill, so the door opens and costs nothing.
  if (pickDifficulty === undefined && bashDifficulty === undefined) return 0;
  const costs: number[] = [];
  // A channel the walker is not allowed to use is graded as no skill at all:
  // the wall, still walkable when nothing else leads there, never a price the
  // plan pays on the strength of a command nobody will send.
  const { pick, bash } = traveller.forcing ?? FORCING_ALL;
  // `any picklocks` still asks for some: the server fails every pick at 0
  // (`canPick`), so a stated 0 is graded as 1. Any strength does open a door
  // that says `any`.
  if (pickDifficulty !== undefined)
    costs.push(gradedCost(pick ? traveller.pickSkill : null, Math.max(1, pickDifficulty)));
  if (bashDifficulty !== undefined)
    costs.push(gradedCost(bash ? traveller.strength : null, bashDifficulty));
  return Math.min(...costs);
}

/**
 * What a door costs this traveller: nothing where a skill it may spend opens
 * it, and where none does and the room's own spell opens it (format 92), the
 * moves the wait would have walked, one tick over the share of ticks that
 * open it. A door slower than `world.spellWayTicks` stays the wall, as a
 * room spell that slow is no way (`spellWays`).
 */
function doorCost(requirement: Requirement, traveller: Traveller): number {
  const forced = forcedDoorCost(requirement, traveller);
  const ticks = openingTicks(requirement);
  if (ticks === null || forced < tuning().world.wallCost) return forced;
  return ticks > tuning().world.spellWayTicks ? forced : ticksAsMoves(ticks);
}

/** The ticks a door the room's own spell opens is expected to take, null where none does. */
function openingTicks(requirement: Requirement | null | undefined): number | null {
  const chance = requirement?.spellOpens?.chance;
  return chance === undefined ? null : Math.ceil(1 / chance);
}

/**
 * Whether a skill this traveller may spend opens a keyed lock without its key,
 * so a plan fetches no key for it (the user, 2026-11-05: Rayzor was sent for
 * the rusty iron key at a `Key: 569 [or 41 picklocks/strength]` door with 43
 * strength). The price's own reading, so the two cannot disagree.
 */
export function skillOpens(requirement: Requirement | null, traveller: Traveller): boolean {
  return (
    requirement?.kind === 'key' &&
    // `edgePenalty`'s key case: a lock is forced only where a pick is stated,
    // and `parseInstruction` states strength only beside one.
    requirement.pickDifficulty !== undefined &&
    forcedDoorCost(requirement, traveller) === 0
  );
}

/** Whether two ways walk the same moves. */
function sameSteps(a: Route, b: Route): boolean {
  return (
    a.steps.length === b.steps.length &&
    a.steps.every(
      (step, index) =>
        step.from === b.steps[index]!.from &&
        step.direction === b.steps[index]!.direction &&
        step.to === b.steps[index]!.to
    )
  );
}

/** The levers a walk to a door's levers pulls, and the walk's cost there and back. */
interface LeverWalk {
  pulled: readonly RemoteLever[];
  detour: number;
}

/** What `Router.pricing` reads of a traveller once for a search (`stepCost`). */
interface Pricing {
  readonly traveller: Traveller;
  /** Whether a gate this traveller cannot pass is priced as a wall or is no way. */
  readonly openGates: boolean;
  /** What a step along a preferred route costs, 1 where none is preferred. */
  readonly discount: number;
  readonly realm: FlatRealm;
  readonly sought: RoomAnswers<boolean> | null;
  readonly danger: RoomAnswers<number | null> | null;
  readonly hazard: RoomAnswers<number | null> | null;
  readonly runDeath: MoveAnswers<number | null> | null;
  readonly unseen: Traveller['unseen'];
}

/** `Traveller.forcing` absent: every barrier switch is the walker's to spend. */
const FORCING_ALL = {
  pick: true,
  bash: true,
  search: true,
  levers: true,
  disarm: true
} as const;

/**
 * The skills a door names that the walker is switched off from using, for the
 * block that says so: *bashing doors is switched off* is a setting somebody
 * can change, where *you have 150 strength* against a 30 door reads as the
 * client contradicting itself.
 */
function switchedOff(
  requirement: Requirement,
  traveller: Traveller
): Array<'picklocks' | 'strength'> {
  const { pick, bash } = traveller.forcing ?? FORCING_ALL;
  const off: Array<'picklocks' | 'strength'> = [];
  if (!pick && requirement.pickDifficulty !== undefined) off.push('picklocks');
  if (!bash && requirement.bashDifficulty !== undefined) off.push('strength');
  return off;
}

/**
 * The barrier switch a hidden exit waits on that this traveller has off, for
 * the block that says so: the same two readings `statedPenalty` walls it by.
 */
function barrierSwitchedOff(
  requirement: Requirement | null,
  traveller: Traveller
): 'search' | 'levers' | null {
  if (requirement?.kind !== 'hidden') return null;
  const may = traveller.forcing ?? FORCING_ALL;
  if (requirement.searchable === true) return may.search ? null : 'search';
  if (openableHere(requirement)) return may.levers ? null : 'levers';
  return null;
}

/** `Traveller.dearerSteps`, or the shipped figure where the asker states none. */
export function dearerStepsOf(traveller: Traveller): number {
  return traveller.dearerSteps ?? DEFAULT_SUPPLIES.dearerSteps;
}

/**
 * The barrier this traveller is priced *through* rather than round: a door, or
 * a keyed lock the realm lets a skill force, with the character below every
 * skill it names. `edgePenalty` walls it (`wallCost`) rather than pruning it,
 * so the router still walks it when nothing else leads there — and that is
 * exactly when the head of the plan has to say so, because the walker will
 * stop at it. Read off the price itself, so it cannot drift from the decision
 * that walked the door; `edgeBlock` stays the mirror of the `null`s alone.
 */
export function edgeWall(
  requirement: Requirement | null,
  traveller: Traveller
): Requirement | null {
  if (!requirement || (requirement.kind !== 'door' && requirement.kind !== 'key')) return null;
  const priced = edgePenalty(requirement, traveller);
  return priced !== null && priced >= tuning().world.wallCost ? requirement : null;
}

/**
 * Why this edge is impassable for this traveller, or `null` when it is not.
 *
 * The mirror of every `null` {@link edgePenalty} returns, and deliberately a
 * separate function rather than a richer return from that one: `edgePenalty` is
 * called once per exit per expansion in the hot loop of an A* over 55,806
 * rooms, and this is called only along a single already-found path. Same
 * decisions, so the two are asserted against each other in the tests — over
 * `REQUIREMENT_KINDS` rather than a hand-written list, because the hand-written
 * one is what let the class gate ship pruning in silence.
 */
export function edgeBlock(
  requirement: Requirement | null,
  traveller: Traveller
): {
  kind: 'key' | 'level' | 'toll' | 'class' | 'race' | 'alignment' | 'item' | 'ability';
  requirement: Requirement;
  /** The item a lever wants, when the block is a hidden exit's; `keyId` otherwise. */
  itemId?: number;
} | null {
  if (!requirement || familyOpens(requirement, traveller.family)) return null;
  switch (requirement.kind) {
    case 'hidden': {
      // A listed pack lacking a lever's item; anything else about a hidden
      // exit is a price, never a block.
      const shut = gatedShut(requirement, traveller);
      if (shut === null) return null;
      const missing =
        shut.verdict !== 'fail' && shut.verdict.needs.kind === 'item'
          ? shut.verdict.needs.item
          : null;
      return { kind: 'item', requirement, ...(missing === null ? {} : { itemId: missing }) };
    }
    case 'key': {
      if (requirement.pickDifficulty !== undefined) return null;
      // A pack nobody has listed, or a shared name that may be the key, does
      // not say the key is missing, so it does not block: the mirror of the price.
      return keyHeld(requirement, traveller) === 'absent' ? { kind: 'key', requirement } : null;
    }
    case 'item': {
      // An item the character may not use blocks whatever the pack holds, and says which half.
      const gate = useGateShut(requirement, traveller);
      if (gate !== null) return { kind: gate, requirement };
      return gatedShut(requirement, traveller) === null ? null : { kind: 'item', requirement };
    }
    case 'level':
    case 'toll':
    case 'class':
    case 'race':
    case 'alignment':
    case 'ability':
      return gatedShut(requirement, traveller) === null
        ? null
        : { kind: requirement.kind, requirement };
    case 'text':
    case 'room-spell': {
      // A room script's wall is named by the gate that shut it, and a room spell's line's.
      const shut = gatedShut(requirement, traveller);
      if (shut === null) return null;
      const missing =
        shut.verdict !== 'fail' && shut.verdict.needs.kind === 'item'
          ? shut.verdict.needs.item
          : null;
      return {
        kind: shut.wall,
        requirement: gateRequirement(shut.gate, requirement),
        ...(missing === null ? {} : { itemId: missing })
      };
    }
    case 'door':
    case 'cast':
    case 'spell':
    case 'trap':
    case 'timed':
    case 'unknown':
      return null;
    default: {
      const never: never = requirement.kind;
      return never;
    }
  }
}

/**
 * A trapped way's price: proportional to the hurt, floored so any trap is
 * worth avoiding, the hurt being the failed disarms' where a disarm costs
 * less than walking in (`trapHurt`, todo 53).
 */
function trapPrice(requirement: Requirement, traveller: Traveller): number {
  // Auto-Disarm Traps off: nobody disarms, so the trap is walked into.
  const disarms = (traveller.forcing ?? FORCING_ALL).disarm;
  const odds = disarms ? disarmOdds(traveller.trapSkill ?? null) : null;
  return 20 + (trapHurt(requirement.damage ?? null, odds, traveller.trapWalkers ?? 1) ?? 0);
}

/**
 * What a condition nobody can evaluate costs.
 *
 * Passable in principle and heavily discouraged in practice: a route through
 * one is better than no route, and the chip shows the realm's own instruction
 * so a person can judge. Named because seven cases reached for the same
 * literal and three of them have since stopped — the ones that stayed are the
 * ones where the fact genuinely is not in the client, and a shared name makes
 * that visible in a way a repeated `60` did not.
 */
const UNEVALUATED = 60;

/** The exit kinds whose instruction is gates the one judge answers (`exitGates`). */
type GatedKind =
  'level' | 'toll' | 'class' | 'race' | 'alignment' | 'ability' | 'item' | 'text' | 'room-spell';

/**
 * What a gated exit costs once its gates pass, and while nobody has said.
 * A level gate on an unread level is cheaper than an unread condition, and a
 * toll costs its small price either way.
 */
const GATED_PRICE: Record<GatedKind, { pass: number; unknown: number }> = {
  level: { pass: 0, unknown: 20 },
  toll: { pass: 8, unknown: 8 },
  class: { pass: 0, unknown: UNEVALUATED },
  race: { pass: 0, unknown: UNEVALUATED },
  alignment: { pass: 0, unknown: UNEVALUATED },
  ability: { pass: 0, unknown: UNEVALUATED },
  item: { pass: 0, unknown: UNEVALUATED },
  // A room script's conditions: the way is offered, never preferred, while any is unread.
  text: { pass: 0, unknown: UNEVALUATED },
  // A room's own spell's line, judged as a script's; the wait is `waits`.
  'room-spell': { pass: 0, unknown: UNEVALUATED }
};

/** The route block a gate kind names when it shuts a way; a kind not here is priced, never a wall. */
type WallKind = 'level' | 'toll' | 'class' | 'race' | 'alignment' | 'item' | 'ability';

/**
 * Which gates wall a way, by the block that names them: a fact about the
 * character that a route can state. What only standing there settles (what
 * lies or stands in the room, a roll, a spell wearing off), carrying something
 * to drop and a ninth life are offered at the unread price: *a scripted way
 * through is priced, never pruned* (realm format 38). An evil-points window
 * walls where the roster word's whole band lies outside it (`bandWithin`).
 */
const WALLS: Partial<Record<GateKind, WallKind>> = {
  level: 'level',
  class: 'class',
  race: 'race',
  standing: 'alignment',
  alignment: 'alignment',
  carry: 'item',
  ability: 'ability',
  copper: 'toll'
};

/** A script's evil-points window in words (`alignment -50 to 29`), for a way it walls. */
function evilWindow(requirement: Requirement): string | undefined {
  const gate = exitGates(requirement)?.find((each) => each.kind === 'alignment');
  return gate === undefined ? undefined : gateWords(gate, t);
}

/** A gated way for this character: open, unread, or walled by a gate and what would open it. */
type Way =
  | 'pass'
  | 'unknown'
  | { wall: WallKind; gate: Gate; verdict: Exclude<Verdict, 'pass' | 'unknown'> };

/** The way a gated exit makes for this character, or null for one whose instruction gives no figure. */
function wayOf(requirement: Requirement, traveller: Traveller): Way | null {
  const gates = exitGates(requirement);
  return gates === null ? null : wayThrough(gates, traveller);
}

type LevelGate = Extract<Gate, { kind: 'level' }>;

/** An exit's level gate, stated as its instruction or as a room script's gate. */
function levelGateOf(requirement: Requirement): LevelGate | null {
  return exitGates(requirement)?.find((gate): gate is LevelGate => gate.kind === 'level') ?? null;
}

/**
 * The level of a member walking behind this character that a level gate
 * shuts out, where this character is not read outside it too: the lowest
 * under a floor, else the highest over a ceiling. Null where no member is.
 */
function memberShutOut(gate: LevelGate | null, traveller: Traveller): number | null {
  if (gate === null) return null;
  const own = judge(gate, traveller);
  if (own !== 'pass' && own !== 'unknown') return null;
  const out = (traveller.walkers ?? []).filter(
    (level): level is number => level !== null && judge(gate, { level }) !== 'pass'
  );
  if (out.length === 0) return null;
  const below = out.filter((level) => gate.min !== undefined && level < gate.min);
  return below.length > 0 ? Math.min(...below) : Math.max(...out);
}

/** The way these gates make for this character. */
function wayThrough(gates: readonly Gate[], traveller: Traveller): Way {
  let unknown = false;
  for (const gate of gates) {
    const verdict = judgeWalking(gate, traveller, traveller.walkers ?? []);
    if (verdict === 'pass') continue;
    const wall = WALLS[gate.kind];
    if (verdict !== 'unknown' && wall !== undefined) return { wall, gate, verdict };
    unknown = true;
  }
  return unknown ? 'unknown' : 'pass';
}

/**
 * What an exit whose spell runs a script costs for what the script does. The
 * step happens, then the script's lines run in order and the first whose
 * gates pass is what happens (`Requirement.script`): one that moves the
 * character is a wall, since they end up somewhere the route did not plan; a
 * gate nobody can read on the way is the unread price; and one that moves
 * nobody, or a run where every line fails, is `'stays'`, which leaves the
 * exit its own price. The pyramid's fourth-floor arch stays at DaoLordQuest 9
 * and is a wall below it.
 */
function scriptPrice(requirement: Requirement, traveller: Traveller): number | 'stays' {
  if (requirement.script === undefined) return UNEVALUATED;
  for (const line of requirement.script) {
    const through = wayThrough(line.gates, traveller);
    if (through === 'unknown') return UNEVALUATED;
    if (through !== 'pass') continue;
    if (line.moves === 'unread') return UNEVALUATED;
    return line.moves ? tuning().world.wallCost : 'stays';
  }
  return 'stays';
}

/**
 * A gated exit's price: a gate that walls is `null`; one nobody has read, or
 * one only being there settles, is the unread price. Unknown never prunes: a
 * character whose sheet nobody has read must still be given a route (todo 03:
 * the crypt's fifteen class doors).
 */
function gatedPrice(
  requirement: Requirement,
  kind: GatedKind,
  traveller: Traveller
): number | null {
  const way = wayOf(requirement, traveller);
  if (way === null) return UNEVALUATED;
  if (way === 'pass') return GATED_PRICE[kind].pass;
  if (way === 'unknown') return GATED_PRICE[kind].unknown;
  return null;
}

/**
 * Whether a toll is open to this traveller and the cash carried pays it: then
 * it costs nothing past the step (the user, 2026-11-03). Paid from the bank
 * or from a purse nobody has read, the walk waits on cash and the toll keeps
 * its price.
 */
function paidFromPurse(requirement: Requirement, traveller: Traveller): boolean {
  const purse = traveller.purse;
  if (purse === null || purse === undefined || purse < tollCharge(requirement)) return false;
  return wayOf(requirement, traveller) === 'pass';
}

/** Whether the pack holds a lock's key; a lock naming no key is opened by nothing carried. */
function keyHeld(requirement: Requirement, traveller: Traveller): PackAnswer {
  if (requirement.keyId !== undefined) return packHolds(traveller, requirement.keyId);
  return traveller.packKnown === true ? 'absent' : 'unknown';
}

/** What walls a gated exit to this character, on the way `gatedPrice` reads: null when it is open or unread. */
function gatedShut(
  requirement: Requirement,
  traveller: Traveller
): Exclude<Way, 'pass' | 'unknown'> | null {
  const way = wayOf(requirement, traveller);
  return way === null || way === 'pass' || way === 'unknown' ? null : way;
}

/** The moves a wait of spell ticks would have walked: each at `walk.passageTickMs` over `world.walkedStepMs`. */
function ticksAsMoves(ticks: number): number {
  return (ticks * tuning().walk.passageTickMs) / tuning().world.walkedStepMs;
}

/** The moves a passage's wait would have walked. */
function waitedMoves(requirement: Requirement | null | undefined): number {
  return ticksAsMoves(requirement?.waits?.ticks ?? 0);
}

/**
 * What one step counts as in moves: a chance way its tries, a passage the
 * moves its wait would have walked, and a door the room's own spell opens
 * the moves of its wait, whoever walks it: the count grades no skill.
 */
function stepMoves(requirement: Requirement | null | undefined): number {
  return (
    (requirement?.tries ?? 1) +
    waitedMoves(requirement) +
    ticksAsMoves(openingTicks(requirement) ?? 0)
  );
}

/**
 * What steps count as moves (`Traveller.countsMoves`, `stepMoves`). What the
 * most direct way is measured in, and the plan it has to beat.
 */
export function movesOf(steps: ReadonlyArray<Pick<RouteStep, 'requirement' | 'scatter'>>): number {
  let moves = 0;
  for (const { requirement, scatter } of steps) {
    moves += stepMoves(requirement) + (scatter?.moves ?? 0);
  }
  return moves;
}

/**
 * What this edge costs: its kind's price (`statedPenalty`, which judges any
 * gates through `wayOf`), plus a timed corridor's rooms. `null` is impassable.
 *
 * A gate the counters answer is answered (2026-09-15): live, `9/1291 go
 * portal` (gated `checkability 133 5`) put a character at rank 4 into the
 * Caves of Chaos instead of `9/1424`, two maps from where the plan believed it
 * was, so a failing ability gate walls the edge and nobody having said is the
 * unread price.
 */
export function edgePenalty(requirement: Requirement | null, traveller: Traveller): number | null {
  const priced = statedPenalty(requirement, traveller);
  if (priced === null) return null;
  // An exit's draw is one wall to every reader but the search, which charges its fall (`stepCost`).
  if (requirement?.spellEffect === 'scatters' && requirement.kind !== 'text') return priced;
  const under = corridorCost(requirement);
  if (under === null) return null;
  return priced + under + hitCost(requirement, traveller);
}

/**
 * The share of health now a way's one-off hit (`Requirement.hit`) takes at
 * its most roll: undefined for a way with no hit, null for a bar unread.
 */
function hitAtMost(
  requirement: Requirement | null,
  traveller: Traveller
): number | null | undefined {
  const hit = requirement?.hit;
  return hit === undefined ? undefined : (traveller.shareOfHealth?.(hit.most) ?? null);
}

/** Whether a way's one-off hit kills at its most on a bar that has been read: the step is deadly. */
function hitKnownToKill(requirement: Requirement | null, traveller: Traveller): boolean {
  const most = hitAtMost(requirement, traveller);
  return typeof most === 'number' && hitWalls(most);
}

/** Whether a portal says one of these phrases (`Traveller.unsaid`). */
function saysAny(exit: WorldExit | PortalExit, phrases: ReadonlySet<string>): boolean {
  if (exit.direction !== 'portal') return false;
  return exit.requirement?.commands?.some((said) => phrases.has(phraseKey(said))) === true;
}

/**
 * What is said to take a way: a `Text:` exit is not walked with a direction,
 * so its first listed phrasing, the canonical one; a room's own spell is
 * waited out with nothing said (`room-spell`); otherwise the direction.
 */
function wayCommand(exit: WorldExit | PortalExit): string {
  return exit.requirement?.kind === 'room-spell'
    ? ''
    : (exit.requirement?.commands?.[0] ?? DIRECTION_COMMAND[exit.direction as Direction]);
}

/**
 * The one-off hit a way walls because nobody has read the bar, for the wall
 * the route names (`RouteBlock` `hit`); null for a way with no hit or a bar
 * that has been read, where a hit that can kill is a deadly step instead.
 */
function hitUnread(requirement: Requirement | null, traveller: Traveller): CommandHit | null {
  const hit = requirement?.hit;
  return hit !== undefined && hitAtMost(requirement, traveller) === null ? hit : null;
}

/**
 * What a room command's spell that lands once costs (`fall` at 5–15): its
 * mean as a share of health now, on the slope a room's own spell is priced
 * on (`dangerPenalty`), and the wall where its most can kill or the bar is
 * unread, the unsafe answer. A fall a dry way round avoids at a like price
 * is walked round.
 */
function hitCost(requirement: Requirement | null, traveller: Traveller): number {
  const hit = requirement?.hit;
  const most = hitAtMost(requirement, traveller);
  if (hit === undefined || most === undefined) return 0;
  const { wallCost } = tuning().world;
  if (hitWalls(most)) return wallCost;
  const share = traveller.shareOfHealth?.(hit.mean) ?? null;
  return dangerPenalty(share, wallCost, routePrices(traveller.prices).dangerCost);
}

/** Whether this traveller ran out of the room for its health a short while ago (todo 73). */
function ranFrom(traveller: Traveller, room: WorldRoom): boolean {
  // The size first: the id is a string built per way, and the sets are nearly always empty.
  const { shunned, avoided } = traveller;
  if (
    (shunned === undefined || shunned.size === 0) &&
    (avoided === undefined || avoided.size === 0)
  ) {
    return false;
  }
  const id = roomId(room.map, room.room);
  return shunned?.has(id) === true || avoided?.has(id) === true;
}

/**
 * What a way in that puts a timed spell on the character costs (todo 104):
 * the rooms under it to the furthest exit that lifts it, against the ticks it lasts.
 * A passage with no way out this side of the spell's end, or one whose
 * length the realm states no duration against, is a wall — unknown is never
 * the reassuring answer, and here the reassuring answer drowns somebody.
 * One a worn item stops is no wall: the plan fetches the item (`hurtsWithout`).
 */
function corridorCost(requirement: Requirement | null): number | null {
  const corridor = requirement?.corridor;
  if (corridor === undefined) return 0;
  if (corridor.stoppers !== undefined) return corridor.rooms;
  if (!corridor.ends || corridor.ticks === undefined) return null;
  return corridor.rooms > corridor.ticks ? null : corridor.rooms;
}

/**
 * Cost added by an edge's requirement, or `null` to prune it entirely.
 *
 * The numbers are relative and only have to order routes sensibly: a plain
 * corridor is 1, so a price of 12 means "worth a dozen extra rooms to avoid".
 * A door the character opens and a toll the purse pays cost nothing past the
 * step (the user, 2026-11-03). The original used −500 for a door, which is a *negative* cost and makes A*
 * prefer doors while breaking admissibility; that looks like a bug rather than
 * an intent, and it is not reproduced.
 */
function statedPenalty(requirement: Requirement | null, traveller: Traveller): number | null {
  if (!requirement || familyOpens(requirement, traveller.family)) return 0;

  switch (requirement.kind) {
    case 'text':
    case 'room-spell':
      // A different command and no obstacle; a room script's conditions are judged.
      return gatedPrice(requirement, requirement.kind, traveller);

    case 'door':
      return doorCost(requirement, traveller);

    case 'key': {
      const held = keyHeld(requirement, traveller);
      // A key held opens it, as a lock picked does: neither costs past the step.
      if (held === 'held') return 0;
      if (requirement.pickDifficulty !== undefined) return forcedDoorCost(requirement, traveller);
      /*
       * No key, and no skill the realm accepts instead — a wall, but only once
       * somebody has looked in the pack.
       *
       * `Traveller.keys` was documented as *item ids carried* and **nothing
       * ever set it**, so this pruned every keyed door in the realm on no
       * evidence at all: the answer was always *you do not have the key*,
       * because the question had never been asked. Now that the pack answers,
       * the silence has to be told from the answer, or the fix would keep the
       * old behaviour under a better name. A shared name on the ring that may
       * be the key is the same silence: the walk tries it (`Barriers`).
       */
      return held === 'absent' ? null : UNEVALUATED;
    }

    case 'level':
      return gatedPrice(requirement, requirement.kind, traveller);

    case 'toll':
      return paidFromPurse(requirement, traveller)
        ? 0
        : gatedPrice(requirement, requirement.kind, traveller);

    case 'hidden': {
      /*
       * A lever that needs an item is a keyed door in another shape: the
       * server refuses the phrase without the item in the pack
       * (`RequirementAction.item`), so a pack that has been listed and lacks
       * it makes the exit a wall, and a pack nobody has listed leaves it the
       * unevaluated price — the same two answers `key` gives, for the same
       * reason. Todo 13: a route was planned through *hold up talisman* at
       * the cost of a free lever, and the character had no talisman.
       */
      const levers = wayOf(requirement, traveller);
      if (levers === 'unknown') return UNEVALUATED;
      if (levers !== null && levers !== 'pass') return null;
      /*
       * Searchable costs the search — `Barriers.searchFor` sends it.
       *
       * An action-gated one costs the levers where the realm puts every one of
       * them in the room the exit leaves from, because `Levers.pullLevers`
       * sends those too: it is the same rung, priced the same way, one command
       * per lever. 150 of the shipped realm's 217 are that shape.
       *
       * Everything else stays expensive rather than impossible, which is what
       * this line has always said. The levers are somewhere else, and this
       * planner still does not plan the detour: `Levers.fetchLever` makes it
       * **reactively**, when the server refuses the step, for the reason the
       * search rung already gives — a gate found open is found open, and a lap
       * should pay for the errand once rather than every time it plans. So the
       * price is what the edge costs when it is already open, plus a
       * discouragement, which is what this is.
       */
      const may = traveller.forcing ?? FORCING_ALL;
      if (requirement.searchable) {
        // Auto-Search Hidden Exits off: the walk stops there, so it is a wall.
        if (!may.search) return tuning().world.wallCost;
        // `100 / Perception` searches and the reprints between them (todo 62).
        const found = searchCost(traveller.perception, tuning().walk.searchRecheckEvery);
        return found === 'unknown' ? 25 : (found ?? tuning().world.wallCost);
      }
      if (openableHere(requirement)) {
        return may.levers ? 25 + 5 * requirement.actions!.length : tuning().world.wallCost;
      }
      // `Hidden/Passable` is walked through unsearched (`HiddenExit.TryMoveThroughExit`);
      // priced free on the user's standing answer to todo 62 (2026-10-11).
      if (requirement.passable === true) return 0;
      return 200;
    }

    case 'trap':
      return trapPrice(requirement, traveller);

    case 'class':
    case 'race':
    case 'alignment':
    case 'ability':
      return gatedPrice(requirement, requirement.kind, traveller);

    case 'cast':
      /*
       * **A cast exit never refuses anybody**, and 217 of the shipped realm's
       * 293 move the character somewhere the exit table does not name — 49 to
       * one known room and 168 to one of several.
       *
       * `CastExit.CanMoveThroughExit` returns `true` unconditionally and
       * `TryMoveThroughExit` moves first and casts second (a reading of the
       * server's source, not a capture). So the old flat discouragement was
       * wrong twice over: it priced 76 plain corridors as half-walls, and it
       * priced a scatter maze as a corridor.
       *
       * **`teleports` is an ordinary step**, because that is what it is: the
       * spell names one room and the router walks the edge to *that* room
       * (`Router.beyond`). It was a wall while the destination was
       * unknown, and the wall was standing in for the unknown rather than for
       * any cost — nothing about walking east out of a Marble Room is
       * expensive, it simply does not go where the exit table says.
       *
       * **`scatters` is priced nowhere near here.** A draw is not an edge, so
       * `search` never relaxes one as a step and this figure is what every
       * *other* reader gets — `withinSteps`, `blocksAlong` — for which *you
       * cannot use this to get anywhere in particular* is exactly what a wall
       * means. What the router does with one instead is `scatterCosts`.
       *
       * A `script` is priced by what its lines do to this character
       * (`scriptPrice`); one that keeps them on course is a plain cast.
       */
      if (requirement.spellEffect === 'scatters') return tuning().world.wallCost;
      if (requirement.spellEffect === 'script') {
        const scripted = scriptPrice(requirement, traveller);
        if (scripted !== 'stays') return scripted;
      }
      return 0;

    case 'spell':
      /*
       * A spell trap, which `SpellTrapExit.CanMoveThroughExit` also lets
       * everybody through: it is a trap and not a gate, so it is priced as one
       * — the same line the `trap` case above uses, against a damage figure
       * `WorldGraph.resolveSpells` read off the realm's own spell table rather
       * than out of the instruction string.
       *
       * A trap that *moves* the character is the cast exit's problem again and
       * gets the cast exit's answer, and so is one whose spell this client
       * could not read — the cast case and this one had priced that the same
       * fact two ways, 60 there and the trap floor here, on the reasoning that
       * a trap is a trap whatever it fires. It is not: an unread script can
       * move the character, which is the one thing the trap floor promises it
       * will not.
       *
       * What is left is a trap with a hurt the realm's table states, priced as
       * the `trap` case above prices one — or with no hurt in it at all, which
       * costs the floor and says *there is a trap here* without inventing a
       * number.
       */
      if (requirement.spellEffect === 'scatters') return tuning().world.wallCost;
      if (requirement.spellEffect === 'script') {
        // A script that keeps the character on course leaves the trap's hurt.
        const scripted = scriptPrice(requirement, traveller);
        if (scripted !== 'stays') return scripted;
      }
      /*
       * A trap that *teleports* is still a trap: `beyond` takes the character
       * to the spell's room and the hurt is charged here as for any other, so
       * this falls through rather than pricing the move at nothing. Neither
       * shipped realm holds one, which is exactly why it must not be a
       * special case nobody exercises.
       */
      return trapPrice(requirement, traveller);

    case 'item':
      // An item its holder may not use is a wall whatever the pack holds.
      if (useGateShut(requirement, traveller) !== null) return null;
      return gatedPrice(requirement, requirement.kind, traveller);

    case 'timed':
      /*
       * `Timed: 0*5 minutes` — one exit in the shipped realm and none at all
       * in the other, which is the whole survey.
       *
       * An exit that is open on a schedule, and this client holds no clock the
       * server shares. A GreaterMUD server builds it as a plain exit
       * (`RoomManager.LoadRooms` case 16, `//fix this`), which `familyOpens`
       * prices free once the wire has said the family (todo 62); anywhere
       * else it stays discouraged and the chip carries the realm's own words.
       */
      return UNEVALUATED;

    case 'unknown':
      return 40;
    default: {
      const never: never = requirement.kind;
      return never;
    }
  }
}

/**
 * A* and the sweeps beside it over one realm's rooms, with what each caches.
 * One per graph, which hands over its tables and the catalogue's rows as the index.
 */
export class Router {
  private readonly rooms: ReadonlyMap<RoomId, WorldRoom>;
  private readonly portals: ReadonlyMap<RoomId, readonly PortalExit[]>;
  private readonly spends: ReadonlyMap<PortalExit, Omit<RouteInvocation, 'at'>>;
  /** What `sweep` reads: the rooms, their portals and where an exit lands. */
  private readonly sweepRooms: SweepRooms;
  /** The rooms by number for the priced searches, built on the first one (`flatRealm.ts`). */
  private flat: FlatRealm | null = null;
  /** The pinned ways, read on the first search (`pinnedWays.ts`), and each pricing along one. */
  private pinned: PinnedRealm | null = null;
  private readonly pinnedPricings = new WeakMap<Pricing, Pricing>();
  private readonly goalMoves = new GoalMoves(() => tuning().world.movesToKept);
  /**
   * The three the scatter solve works from, all built on first use and none of
   * them on load: a realm's rooms are read at startup and most sessions never
   * plan through a draw, so the index that answers *what leads here* (140,000
   * entries on Paradigm, 144ms) is owed to the first route that needs it and
   * to no other. See `scatterDoors`, `reverse` and `scatterCosts`.
   */
  private draws: Map<number, ScatterSpell> | null = null;
  /** Every room something leads into, a draw's landings included: `hasWayIn`. */
  private entered: Set<RoomId> | null = null;
  /**
   * The scatter solve's answers per goal and traveller, and its door sweeps
   * (`doorCosts`): one route asks the solve for
   * the traveller and for its moves alone (`scatterMoves`), and a quest reach asks for
   * hundreds of goals as one traveller. Kept by value (`TravellerKept`).
   */
  private readonly solved = new TravellerKept<string, Traveller, ReadonlyMap<number, number>>(
    () => tuning().world.scatterSolvesKept,
    tuning
  );
  private readonly doorSweeps = new TravellerKept<
    null,
    Traveller,
    ReadonlyMap<number, Map<RoomId, number>>
  >(() => tuning().world.scatterSolvesKept, tuning);
  private readonly nearSweeps = new TravellerKept<
    string,
    Traveller,
    ReadonlyMap<number, Map<RoomId, number>>
  >(() => tuning().world.scatterSolvesKept, tuning);
  /** When the innermost `budgeted` run must stop, by `performance.now()`; null outside one. */
  private spendBy: number | null = null;
  private settledSince = 0;
  /** Every room a scatter lands in, built with `scatterDoors`' first answer. */
  private landed: ReadonlySet<RoomId> | null = null;
  /** Every item the realm demands on an exit and names — `namedExitItems`. */
  private exitItems: readonly number[] | null = null;
  /** The rooms casting each spell, per spell id, built on first ask — `roomSpells`. */
  private casting: ReadonlyMap<number, ReadonlySet<RoomId>> | null = null;
  /** What the traveller's own functions answered in the ask under way (`asking`); null outside one. */
  private memo: AskMemo | null = null;
  /**
   * Every room any landing can reach, ignoring the traveller — built once.
   *
   * A **superset**, deliberately: it is asked only to rule the second search
   * out, so it must never be smaller than the truth.
   *
   * `landingsAhead` alone cannot tell the Catacombs — where the landing does
   * reach the goal — from the other stranded pockets where it never could, so
   * without this a blocked route to any of them paid a full extra A* to
   * discover there had never been a way. **A narrow guard, measured**: the
   * union covers 51,994 of Paradigm's 57,511 rooms, so it rules out the ~5,500
   * in other pockets and nothing else. Worth its one cached sweep because the
   * search it skips is the exhaustive kind — a blocked route walks everything
   * the character can reach — and not worth mistaking for a saving on the
   * ordinary path, which it does not touch.
   */
  private landingReachable: ReadonlySet<RoomId> | null = null;
  /** Which rooms the realm joins at all, gates ignored: built on first ask. See `joins`. */
  private realmJoins: RealmJoins | null = null;
  /** Each door's lever detour, per traveller, so a search sweeps a door once. See `leverDetour`. */
  private readonly leverDetours = new WeakMap<Traveller, Map<string, LeverWalk | null>>();
  /** Whether a lever detour is being swept, so the sweep prices none of its own. */
  private pricingLever = false;
  /** The traveller's `sys go` towns as portals. See `SysGoWays`. */
  private readonly sysGoWays: SysGoWays;

  constructor(private readonly index: RoomIndex) {
    // Held rather than asked for: read on every edge of every search, and the
    // index fills its tables but never replaces one.
    this.rooms = index.roomsById;
    this.portals = index.portalsByRoom;
    this.spends = index.spendsByEdge;
    this.sysGoWays = new SysGoWays((id) => this.rooms.has(id));
    this.sweepRooms = {
      roomsById: this.rooms,
      portalsFrom: (id) => this.portalsFrom(id),
      beyond: (exit) => this.beyond(exit)
    };
  }

  /**
   * The scripted teleports a room offers, as the router walks them.
   *
   * For the map's off-plane marks: a portal is not in `WorldRoom.exits` —
   * it comes from the room's script, not the exit table — so a picture that
   * wants to offer *go vortex* as a way out has to ask for it here. Empty
   * for the ordinary room.
   */
  portalsFrom(id: RoomId): readonly PortalExit[] {
    return this.portals.get(id) ?? [];
  }

  /**
   * Whether a portal is shut to this traveller (`Traveller.noVortex`,
   * `unsaid`). Asked where a step is priced, so every search and sweep reads
   * it: skipped by the search alone, a jump off the Silvermere bridge was
   * priced as walking on from the river by the vortex the walk went around.
   */
  private shutPortal(
    { traveller, realm }: Pricing,
    from: RoomId,
    exit: WorldExit | PortalExit,
    entered: number
  ): boolean {
    if (exit.direction !== 'portal') return false;
    if (traveller.unsaid !== undefined && saysAny(exit, traveller.unsaid)) return true;
    if (traveller.noVortex !== true) return false;
    const saidIn = this.rooms.get(from)?.name;
    const lands = entered === -1 ? undefined : realm.rooms[entered]!.name;
    return (exit.requirement?.commands ?? []).some((said) => isVortexOrPlane(said, saidIn, lands));
  }

  /**
   * Whether any exit or teleport leads into the room, or a draw can land in
   * it. The realm holds rooms nothing leads into (Silvermere has a Town Gates
   * and a Park Plaza that only lead out into their namesakes); the game view's
   * map keeps them off the streets they lead into.
   */
  hasWayIn(id: RoomId): boolean {
    if (this.entered === null) {
      const flat = this.flatRooms();
      this.entered = new Set(flat.ids.filter((_, room) => flat.waysIn[room]!.length > 0));
      for (const draw of this.scatterDoors().values())
        for (const room of draw.rooms) this.entered.add(room);
    }
    return this.entered.has(id);
  }

  /**
   * The room an edge actually reaches, which is not always the one it names.
   *
   * An exit whose cast teleports puts the character in the spell's room and
   * never in the exit table's: `TryMoveThroughExit` moves them into the room
   * the table names and the cast moves them straight out again, so the table's
   * room is a place they are in for no time at all and cannot act in. 49 exits
   * in each shipped realm — every wrong square of the Marble Rooms, all of
   * which land in the Grand Hallway (17/2982).
   *
   * **Public because every reader that follows an edge has to come through
   * here**, and the first cut of this was private and several did not: the map
   * drew `17/3082 e` to a Marble Room while the plan walked it to the Grand
   * Hallway, the rest-next-door peek stepped through one expecting to step
   * back, and `RoomTracker.notice` wrote a permanent *discovery* of a way
   * the realm describes in full, because each tested the table's room.
   *
   * A scatter has no answer to give and keeps the table's room — nothing may
   * walk one, `scatterCosts` reasons about it instead, and a caller that would
   * *follow* an edge must skip one outright rather than believe this.
   */
  beyond(exit: WorldExit | PortalExit): RoomId {
    const landing = exit.requirement?.landing;
    if (landing !== undefined && exit.requirement?.spellEffect === 'teleports') {
      const there = roomId(landing.map, landing.low);
      if (this.rooms.has(there)) return there;
    }
    return roomId(exit.map, exit.room);
  }

  /**
   * Every room within `steps` moves of `from`, with the fewest steps to each
   * — a plain breadth-first sweep over the exits and portals, pricing nothing.
   *
   * For a question about the *neighbourhood* (where to hunt, todo 05) rather
   * than a way to one room: a route per candidate costs the main thread
   * 51ms median on Paradigm and there are thousands of candidates, while
   * this walks each room once. A door or a level gate is an exit here; the
   * route the reader then asks for prices it. Bounded by `steps`, and by the
   * realm: a sweep that reaches nothing new stops.
   */
  withinSteps(from: RoomId, steps: number, traveller?: Traveller): Map<RoomId, number> {
    if (!this.rooms.has(from)) return new Map();
    const open = (exit: WorldExit | PortalExit): boolean =>
      traveller?.walled?.has(this.beyond(exit)) !== true;
    const wall = tuning().world.wallCost;
    const passable = (requirement: Requirement | null): boolean => {
      if (traveller === undefined) return true;
      const penalty = edgePenalty(requirement, traveller);
      return penalty !== null && penalty < wall;
    };
    /*
     * A gate this traveller cannot pass is skipped (todo 09, 2026-09-13).
     * Without a traveller the sweep is the plain neighbourhood and a locked
     * door counts as an exit, which is right for what is near and wrong for
     * where this character can go: the hunting survey offered lairs behind
     * gates it could not route through, and a loop started on one stood
     * still. `edgePenalty` answers `null` for the conditions that are
     * impassable rather than dear, the test the router makes one step at a
     * time, and an exit priced at `wallCost` (2026-10-02) is a door this
     * character cannot force, so no spot behind one is offered.
     *
     * An exit that draws is skipped for everyone. A scatter reaches no
     * particular room, and counting the room its exit table names as one
     * step away had the hunting survey offering lairs across the Warped
     * Asylum as neighbours of the ward outside it. A portal carries a `level`
     * requirement of its own where the realm gates one
     * (`WorldGraph.linkPortals`).
     */
    return this.sweepFrom(from, {
      lands: 'beyond',
      portals: true,
      steps,
      walks: (way) =>
        (way.direction === 'portal' || way.requirement?.spellEffect !== 'scatters') &&
        passable(way.requirement ?? null) &&
        open(way)
    });
  }

  /**
   * Every room a breadth-first sweep by `rules` reaches, with the fewest moves
   * to each (`navigation/sweep.ts`): the one walk over exits room by room, for
   * a question no route answers, such as which lair is nearest or how long a
   * passage is. Prices nothing.
   */
  sweepFrom(from: RoomId, rules: SweepRules): Map<RoomId, number> {
    return sweep(this.sweepRooms, from, rules);
  }

  /**
   * The closest room satisfying `want`, by unobstructed steps, as a route.
   *
   * Breadth-first over exits with no requirement — a door, a key, a level gate
   * or a `Text:` phrasing is a step this deliberately does not plan through —
   * so what comes back is walkable as it stands, or null within `limit` steps.
   * For "the nearest shop", which `route` cannot answer without a destination.
   */
  nearest(
    from: RoomId,
    want: (room: WorldRoom) => boolean,
    limit = 30,
    through: (requirement: Requirement) => boolean = () => false
  ): Route | null {
    if (!this.rooms.has(from)) return null;
    const cameFrom = new Map<RoomId, { prev: RoomId; exit: WorldExit }>();
    const depth = new Map<RoomId, number>([[from, 0]]);
    const queue: RoomId[] = [from];
    while (queue.length > 0) {
      const id = queue.shift()!;
      const room = this.rooms.get(id);
      if (!room) continue;
      const here = depth.get(id) ?? 0;
      // Nobody in particular is walking it, so nothing is priced against anybody.
      if (id !== from && want(room)) return this.buildRoute(cameFrom, id, here, {});
      if (here >= limit) continue;
      for (const exit of room.exits) {
        if (exit.requirement !== null && !through(exit.requirement)) continue;
        const next = `${exit.map}/${exit.room}`;
        if (depth.has(next)) continue;
        depth.set(next, here + 1);
        cameFrom.set(next, { prev: id, exit });
        queue.push(next);
      }
    }
    return null;
  }

  /**
   * `run` with every search and sweep inside it, sub-routes included, held to
   * `ms` of the thread; null where they spent it. Each loop looks at the clock
   * every `BUDGET_STRIDE` rooms. Nothing is kept from a search that stopped: each cache is
   * written when its answer is whole. A budget inside another keeps the
   * sooner end, and a spent outer one is thrown on to its own caller.
   */
  budgeted<T>(ms: number, run: () => T): T | null {
    const outer = this.spendBy;
    const by = performance.now() + ms;
    this.spendBy = outer === null ? by : Math.min(outer, by);
    try {
      return run();
    } catch (error) {
      if (!(error instanceof BudgetSpent)) throw error;
      if (outer !== null && performance.now() >= outer) throw error;
      return null;
    } finally {
      this.spendBy = outer;
    }
  }

  /**
   * Runs one ask, however many searches and sweeps it makes, keeping what the
   * traveller's own functions answer about a room until it returns
   * (`AskMemo`). An ask inside another shares the outer one's answers. The
   * work is synchronous: a promise would keep answers past the facts they
   * were read from, so one is refused.
   */
  asking<T>(run: () => T): T {
    if (this.memo !== null) return run();
    this.memo = new AskMemo();
    try {
      const answer = run();
      if (answer instanceof Promise) throw new Error('Router.asking was handed asynchronous work');
      return answer;
    } finally {
      this.memo = null;
    }
  }

  private pins(): PinnedRealm {
    return (this.pinned ??= pinnedRealmOf(this.rooms, (exit) => this.beyond(exit)));
  }

  /** A pinned way's price (`pinnedPrice`), with what spells are up not judged (`spellsUnjudged`). */
  private pinnedCost(pricing: Pricing, edge: PinnedEdge): number | null {
    const along = spellsUnjudged(pricing, this.pinnedPricings);
    return pinnedPrice(edge, along.traveller, ({ from, exit, to }) =>
      this.priceStep(along, from, exit, along.realm.numbers.get(to) ?? -1)
    );
  }

  private flatRooms(): FlatRealm {
    return (this.flat ??= flatRealm({
      ...this.sweepRooms,
      draws: () => [...this.scatterDoors()].map(([spell, { rooms }]) => ({ spell, rooms }))
    }));
  }

  /** One room settled under a budget: past its time, the search stops (`budgeted`). */
  private spend(): void {
    if (this.spendBy === null) return;
    this.settledSince += 1;
    if (this.settledSince < BUDGET_STRIDE) return;
    this.settledSince = 0;
    if (performance.now() > this.spendBy) throw new BudgetSpent();
  }

  /**
   * A* from one room to another.
   *
   * Rooms carry no coordinates, only `map/room` identifiers, so the heuristic
   * is the fewest moves from each room to the goal with every gate open
   * (`search`, `movesTo`), which no way can cost less than.
   */
  route(from: RoomId, to: RoomId, traveller: Traveller = {}, options: RouteOptions = {}): Route {
    const start = this.rooms.get(from);
    const goal = this.rooms.get(to);

    if (!start) {
      return {
        steps: [],
        cost: 0,
        blocked: true,
        reason: t('cards.route.reasons.unknownStartRoom', { roomId: from })
      };
    }
    if (!goal) {
      return {
        steps: [],
        cost: 0,
        blocked: true,
        reason: t('cards.route.reasons.unknownDestinationRoom', { roomId: to })
      };
    }
    if (from === to) return { steps: [], cost: 0, blocked: false };
    const walker =
      options.dryOf === undefined ? traveller : this.dry(from, to, traveller, options.dryOf);
    if (options.fewest !== undefined) {
      const fewest = this.fewestMoves(from, to, walker, options.fewest);
      return fewest ?? unrouted(t('cards.route.reasons.noneFewer'));
    }
    return this.roundRanFrom(from, to, goal, walker, options);
  }

  /**
   * The traveller with every room a hazard's stopper is wanted for walled
   * (`RouteOptions.dryOf`), the way's own ends aside.
   */
  private dry(
    from: RoomId,
    to: RoomId,
    traveller: Traveller,
    hazards: readonly RouteHazard[]
  ): Traveller {
    const walled = new Set([...(traveller.walled ?? []), ...this.stopperRooms(hazards)]);
    walled.delete(from);
    walled.delete(to);
    return { ...traveller, walled };
  }

  /**
   * The way round the rooms this traveller ran from (`Traveller.shunned`, a
   * trip's alone), where it is survivable; otherwise the way through them.
   *
   * Todos 73 and 19, the user (2026-10-03): a room run from is kept out of
   * only when another way round it exists that the engine prices as
   * survivable, which is a way under `wallCost`: no door it cannot force, no
   * lair expected to kill. A trip with no such way goes through as planned,
   * and says so (`Route.ranFrom`). The route's own ends are let through. The
   * way through is planned first, so a trip that meets none of them pays for
   * one search.
   */
  private roundRanFrom(
    from: RoomId,
    to: RoomId,
    goal: WorldRoom,
    traveller: Traveller,
    options: RouteOptions
  ): Route {
    const fled = new Set([...(traveller.shunned ?? []), ...(traveller.avoided ?? [])]);
    fled.delete(from);
    fled.delete(to);
    const plain: Traveller = { ...traveller, shunned: undefined, avoided: undefined };
    const through = this.plan(from, to, goal, plain, options);
    if (fled.size === 0 || through.blocked) return through;
    const met = new Map<RoomId, string>();
    for (const step of through.steps) if (fled.has(step.to)) met.set(step.to, step.name);
    if (met.size === 0) return through;
    // A room run from and an avoided one are told apart: the second is the player's choice.
    const rooms = [...met]
      .filter(([id]) => traveller.shunned?.has(id) === true)
      .map(([id, name]) => ({ id, name }));
    const avoided = [...met]
      .filter(([id]) => traveller.shunned?.has(id) !== true)
      .map(([id, name]) => ({ id, name }));
    const said = (round: boolean): Pick<Route, 'ranFrom' | 'avoidedThrough'> => ({
      ...(rooms.length > 0 ? { ranFrom: { round, rooms } } : {}),
      ...(!round && avoided.length > 0 ? { avoidedThrough: avoided } : {})
    });
    const round = this.plan(from, to, goal, { ...plain, shunned: fled }, options);
    // Survivable: nothing walled and no step the character is expected to die on.
    return !round.blocked && round.cost < tuning().world.wallCost && !deadlyAlong(round)
      ? { ...round, ...said(true) }
      : { ...through, ...said(false) };
  }

  /**
   * `route` past its checks and the rooms run from: the plan for `traveller`,
   * and the alternatives a reader chooses between.
   */
  private plan(
    from: RoomId,
    to: RoomId,
    goal: WorldRoom,
    traveller: Traveller,
    options: RouteOptions
  ): Route {
    /*
     * **A room nothing joins is answered before any search.** Every search
     * below, the explanation's gates-open one included, would walk all the
     * character can reach to find nothing: four to six exhaustive passes,
     * 1.1 to 2 seconds on gmud for each of the two Sysop trainers nobody
     * walks into, on every trainer price (2026-10-02).
     */
    if (!this.joined(from, to, traveller)) return unjoined();
    // Bounded, a way under the bound is all that is wanted, and none is said as that.
    if (options.within !== undefined) {
      const under = this.searchTowns(from, to, goal, traveller, options.within).result;
      if (under.found === null) {
        return unrouted(t('cards.route.reasons.noneCheaper'));
      }
      return this.buildRoute(under.found.cameFrom, to, under.found.cost, traveller, false);
    }
    /*
     * **The way that always arrives first, and only then the one that gambles.**
     *
     * A draw is the last resort by construction — a maze is a maze because
     * walking out of it is not on offer — so asking for it up front would
     * spend the solve's backward sweeps on every route in the realm to
     * discover, almost every time, that there was a corridor all along. It is
     * asked for exactly when there is no corridor, which is the case the old
     * man's cell is: the Warped Asylum has one entrance and stepping through
     * it hands you to the dice.
     */
    /*
     * And where the way that arrives passed a door whose draw might undercut
     * it, that draw is weighed too, alone, and the cheaper kept (the user,
     * 2026-12-18): the vine bridge's fall to the Large Mound was never weighed
     * against the boat through Tasloi Village. Solving every draw for those
     * routes put the median at 75ms from 18ms over 80 random pairs (the
     * desert's sandstorm has 979 doors).
     */
    const { walker, result: walkable } = this.searchTowns(from, to, goal, traveller);
    const draws: DrawAsk =
      walkable.found === null
        ? walkable.drawsAhead
        : options.keepWayFound !== true &&
          walkable.doorsBelow.length > 0 &&
          walkable.found.cost < tuning().world.wallCost && {
            only: new Set(walkable.doorsBelow)
          };
    const drawn =
      draws === false
        ? walkable.found
        : (this.search(from, to, goal, walker, false, draws).found ?? walkable.found);
    /*
     * **And after the dice, the pack.**
     *
     * The same last-resort rule the draw above follows, for the same reason
     * and one rung further down: an item that teleports spends a charge, so it
     * is not something to take on the way to somewhere a corridor already
     * reaches. Asked only when nothing else arrives at all — which is exactly
     * the Catacombs, whose 173 rooms no exit in either database enters, and
     * which is why this is not gated on `RouteOptions.alternatives` the way
     * the shortcut below is. A way that does not otherwise exist is not an
     * alternative; it is the route.
     *
     * Costs nothing where the realm holds no such item, which is every realm
     * but these two and most pairs of rooms in both.
     */
    const item =
      drawn === null && walkable.landingsAhead && this.landingsReach().has(to)
        ? this.search(from, to, goal, traveller, false, draws, true).found
        : null;
    const found = drawn ?? item;
    if (found) {
      const route = this.buildRoute(found.cameFrom, to, found.cost, traveller, draws);
      // The other ways weigh a near draw only where the plan took one: a draw weighed and lost
      // leaves a walked way, whose most direct and different ways stand.
      const taken: DrawAsk =
        typeof draws === 'object' && !route.steps.some((step) => step.scatter !== undefined)
          ? false
          : draws;
      // A route that crosses a wall (a door the character cannot force, a deadly
      // lair) carries what the gates-open way needed, *the shorter way needs
      // amber talisman* (todo 13), beside the way round the worst of it: both,
      // since a deadly lair always takes the walled branch below. The other
      // ways only for a route planned to be read, and not on the read the
      // panel opens on (`RouteOptions.first`).
      const rest = options.alternatives === true && options.first !== true;
      const other = rest ? this.otherWay(from, to, goal, route, traveller, taken) : null;
      const equipped = rest ? this.carrying(from, to, goal, route, traveller, taken) : null;
      // And the way that spends a charge to skip the walk — offered, never
      // planned. See `Route.viaItem`.
      const invoked = rest ? this.viaItem(from, to, goal, route, traveller, taken) : null;
      // And a way that is simply not this one — asked for by name, over and
      // over, and defined by what it is not rather than by what it assumes.
      // See `Route.another`.
      const different = rest ? this.another(from, to, goal, route, traveller, taken) : null;
      // And the fewest moves, whenever the plan takes more. See `Route.direct`.
      const direct = options.alternatives === true ? this.direct(from, to, route, traveller) : null;
      // And the shorter way a gate keeps the character off. See `Route.closed`.
      const closed =
        rest && found.cost < tuning().world.wallCost
          ? closedWay(
              {
                fewest: (unread, under) =>
                  this.search(from, to, goal, unread, false, false, false, under - 1).found,
                blocks: (one) => this.blocksAlong(one.cameFrom, to, traveller),
                way: (one) => this.buildRoute(one.cameFrom, to, 0, traveller, false)
              },
              traveller,
              movesOf((direct ?? route).steps)
            )
          : null;
      // And what walls the ways that want no stopper, for the refusal's trace.
      const dry =
        options.withoutStopper === true
          ? this.withoutStopper(from, to, goal, route, traveller, taken)
          : null;
      // A different way with the same steps as the most direct way is offered once, as the most
      // direct way. The way round and the way with the items stay: each says why it is walked.
      const differing =
        different !== null && direct !== null && sameSteps(different, direct) ? null : different;
      const planned: Route = {
        ...route,
        ...(other === null ? {} : { otherWay: other }),
        ...(equipped === null ? {} : { carrying: equipped }),
        ...(invoked === null ? {} : { viaItem: invoked }),
        ...(differing === null ? {} : { another: differing }),
        ...(direct === null ? {} : { direct }),
        ...(closed === null ? {} : { closed }),
        ...(dry === null ? {} : { withoutStopper: dry }),
        // A door it holds no key for, which the engine may plan a way through.
        ...(walkable.keysAhead ? { keysAhead: true as const } : {})
      };
      if (found.cost >= tuning().world.wallCost) {
        /*
         * And what the plan *itself* crosses. A door below the character's
         * skills is priced as a wall and walked when nothing else leads
         * there, and until this was named the plan said nothing: eighty-six
         * steps to the Massive Doors, then the walker's *requires 81; this
         * character has 0 picklocks*. The gates-closed path holds nothing
         * pruned, so this names the graded walls and nothing else.
         */
        const walls = this.blocksAlong(found.cameFrom, to, traveller);
        const named: Route = walls.length > 0 ? { ...planned, walls } : planned;
        const opened = this.search(from, to, goal, traveller, true, draws).found;
        if (opened !== null && opened.cost < found.cost) {
          const blocks = this.blocksAlong(opened.cameFrom, to, traveller);
          if (blocks.length > 0) return { ...named, blocks };
        }
        return named;
      }
      return planned;
    }

    /*
     * Nothing walkable, so ask again with the gates open — and report the gates
     * on *that* path.
     *
     * Which pruned edges are worth naming was the open question here, and the
     * answer that is honest rather than merely cheap is: the ones standing on
     * the route this character would otherwise have had. Every pruned edge in a
     * 55,806-room realm is noise — most of them are nowhere near the
     * destination — and a list of forty locked doors says less than none.
     *
     * The second search costs nothing in the common case because it only runs
     * when the first has already failed, which is the case where there is
     * nothing else to spend the time on.
     */
    // And the explanation looks through the pack too: an item landing is a gate
    // held open like any other, so a cave the realm has a way into *needs potion
    // of levitation* where it said *the realm data joins no path*.
    /*
     * **The walk is explained first, and the item beside it.** One search
     * with the gates open and the pack enabled explained the cheapest opened
     * way, which for a character standing where a token lands is the token:
     * a level-21 character on the Sandbar was told only that the token of
     * Silvermere needs level 25, and not that the walk out wants a rope and
     * grapple — the half a person can act on (2026-09-21). So the walk's
     * blocks are named, and the item's are added where an item lands
     * somewhere the walk could not reach; a refusal keeps its candidates.
     */
    const ignoring = this.search(from, to, goal, traveller, true, walkable.drawsAhead, false).found;
    const blocks = ignoring ? this.blocksAlong(ignoring.cameFrom, to, traveller) : [];
    const invoked =
      walkable.landingsAhead && this.landingsReach().has(to)
        ? this.search(from, to, goal, traveller, true, walkable.drawsAhead, true).found
        : null;
    const seen = new Set(blocks.map((block) => blockKey(block)));
    const spent =
      invoked === null
        ? []
        : this.blocksAlong(invoked.cameFrom, to, traveller).filter(
            (block) => !seen.has(blockKey(block))
          );
    const named = [...blocks, ...spent];
    const drawItems =
      named.length === 0 && walkable.drawsAhead
        ? this.drawItemsWanted(from, to, goal, traveller)
        : [];
    const reasons = named.length > 0 ? named : drawItems.length > 0 ? drawItems : unjoinedBlocks();
    return {
      steps: [],
      cost: 0,
      blocked: true,
      // Still a sentence, because everything that already reads `reason` goes
      // on working; the facts are beside it for anything that wants more.
      reason: reasons.map(describeBlock).join('; '),
      blocks: reasons
    };
  }

  /**
   * The way that always arrives, and the traveller it was searched for: one
   * with no `sys go` town where a town is taken only for the saved routes
   * past it (`Traveller.preferred`). At a tenth a step, `sys go sil` and 96
   * steps, most of them on Soul's saved routes, cost 28.1 against 28.3 for
   * the 19 from the Spartan Bedroom (7/1258) to the Room Of Change
   * (2027-01-01). A town worth it with no route saved is kept, and the other
   * ways on the card may still take one. `sweepTo` prices a room the same.
   */
  private searchTowns(
    from: RoomId,
    to: RoomId,
    goal: WorldRoom,
    traveller: Traveller,
    ceiling = Infinity
  ): { walker: Traveller; result: SearchResult } {
    const asked = (walker: Traveller, within = ceiling): SearchResult =>
      this.search(from, to, goal, walker, false, false, false, within);
    const towns = this.sysGoWays.of(traveller.sysGo);
    const byTown = ({ found }: SearchResult): boolean =>
      found !== null &&
      linksOf(found.cameFrom, to).some(
        ({ prev, exit }) => prev === from && towns.includes(exit as PortalExit)
      );
    const result = asked(traveller);
    if ((traveller.preferred?.size ?? 0) === 0 || !byTown(result)) {
      return { walker: traveller, result };
    }
    if (byTown(asked(withoutSaved(traveller), Infinity))) {
      return { walker: traveller, result };
    }
    const walker = withoutTowns(traveller);
    return { walker, result: asked(walker) };
  }

  /**
   * The items a draw's door wants that each make the way, for a refusal
   * nothing else explains. The solve leaves out a door the traveller cannot
   * pass, gates open or not, since a wall paid on every try never settles
   * (`scatterCosts`); so the obsidian talisman at an obelisk is named here,
   * one search holding each item.
   */
  private drawItemsWanted(
    from: RoomId,
    to: RoomId,
    goal: WorldRoom,
    traveller: Traveller
  ): RouteBlock[] {
    const doors = new Map<number, RoomId>();
    for (const spell of this.scatterDoors().values()) {
      for (const { at, exit } of spell.doors) {
        for (const item of itemsDemanded(exit.requirement ?? null)) {
          if (traveller.keys?.includes(item) === true) continue;
          // A door outside the goal, where there is one, is where the item is used.
          if (!doors.has(item) || doors.get(item) === to) doors.set(item, at);
        }
      }
    }
    return [...doors].flatMap(([item, at]): RouteBlock[] => {
      const holding = { ...traveller, keys: [...(traveller.keys ?? []), item] };
      if (this.search(from, to, goal, holding, false, true).found === null) return [];
      const itemName = this.index.item(item)?.name;
      const name = this.rooms.get(to)?.name ?? to;
      return [{ kind: 'carry', at, to, name, itemId: item, ...(itemName ? { itemName } : {}) }];
    });
  }

  /**
   * A way round the worst rooms on a route, where there is one.
   *
   * **The sentence this exists for is *and there is no other way*.** The
   * router walls a deadly lair rather than pruning it, so such a room is an
   * expensive option the cheapest route happened to include — and saying
   * there is no other way was asserting an absolute from a relative result.
   * A reader deciding whether to walk into something expected to kill them
   * deserves the client to have actually looked.
   *
   * What counts as *the worst* is deliberately narrow: a room expected to kill
   * (`deadly`), a room whose own spell takes a real share of the bar
   * (`otherWayShare`), and a door this character cannot force or a corridor
   * the server refused this session — priced as walls and walked only when
   * nothing else leads there, which is when the reader most wants the way
   * round. An exit with a level gate counts too, passed or not: a portal is
   * where a party member left behind splits the party, and the reader
   * chooses. A toll or a plain door is not: those are conditions the reader
   * clears by walking. The rooms are avoided as rooms; a door is avoided as
   * the one *edge* it stands on (`Traveller.avoidEdges`), because the room
   * behind it is where the way round has to arrive.
   *
   * Offered only when it genuinely differs: a way that walks the same worst
   * rooms is the same way with a different corner turned, which is what the
   * player asked not to be shown — *n, n, e from the bank instead of e, n, n*.
   * The cost is one extra A* per route that has something bad on it, and none
   * at all for the ordinary route across town.
   */
  private otherWay(
    from: RoomId,
    to: RoomId,
    goal: WorldRoom,
    route: Route,
    traveller: Traveller,
    draws: DrawAsk
  ): Route | null {
    const { otherWayShare, otherWayRun } = tuning().world;
    const worst = new Set<RoomId>();
    const walls = new Set<string>();
    for (const step of route.steps) {
      if (
        step.deadly === true ||
        (step.hazard ?? 0) >= otherWayShare ||
        (step.runDeath ?? 0) >= otherWayRun
      )
        worst.add(step.to);
      const edge = edgeKey(step.from, step.direction);
      // A door the realm names a word for is not something to search round:
      // `stepCost` prices it as the lever it is, so this has to read it the
      // same way or the two disagree about what the plan crosses.
      const walled =
        edgeWall(
          standingRequirement(step.requirement, step.from, step.direction, traveller),
          traveller
        ) !== null &&
        this.leverPrice(step.from, step.direction, step.requirement?.actionsNeeded, traveller) ===
          null;
      // A level gate is offered a way round whatever levels the party has been read at
      // (Ray, 2026-12-16: the treetops way beside the Negative Power Plane's portals).
      const levelled = step.requirement != null && levelGateOf(step.requirement) !== null;
      if (walled || levelled || traveller.refused?.has(edge) === true) {
        walls.add(edge);
      }
    }
    // The destination itself is never avoidable: a route that refused to enter
    // the room it is planned to is not a route.
    worst.delete(to);
    if (worst.size === 0 && walls.size === 0) return null;

    /*
     * **With the gates open**, like the search that explains a refusal. A way
     * round a room expected to kill is very often a door this character cannot
     * open — and pruning that door means finding nothing and saying *there is
     * no other way* about a route that exists and merely wants a key. What is
     * impassable is priced rather than removed, and named below.
     */
    const round = this.search(
      from,
      to,
      goal,
      { ...traveller, avoid: worst, avoidEdges: walls },
      true,
      draws
    ).found;
    if (round === null) return null;
    const other = this.buildRoute(round.cameFrom, to, round.cost, traveller, draws);
    /*
     * **A way round is expected to be dearer, so cost is not the test.** That
     * is why it was not chosen, and offering it asks the reader to make the
     * trade the router already made silently. One thing is the test: it must
     * not be deadly itself, because a way round a room expected to kill you
     * that walks into another one has answered the question with the same
     * word.
     *
     * Cost was the test, briefly, and it made the whole search pointless for
     * the case it exists for: pruning can only remove options, so a way round
     * always costs **at least** what the plan costs — and a plan holding a
     * deadly room costs `wallCost`, so every alternative was refused on the
     * one route whose panel says *and there is no other way*.
     *
     * A route that crosses a wall carries what it needs, exactly as the plan
     * does: trading a certain death for a door somebody can go and find the
     * key to is the choice worth putting in front of them, and it is only a
     * choice if the door is named.
     */
    if (deadlyAlong(other)) return null;
    const walled = this.blocksAlong(round.cameFrom, to, traveller);
    /*
     * Handed back with no `otherWay` of its own: an alternative is read and
     * chosen, never used to plan a third. `buildRoute` sets none, so this is a
     * statement about what is *not* done rather than something to strip.
     * What it crosses is its own (`walls`), not what a cheaper way needed.
     */
    return walled.length > 0 ? { ...other, walls: walled } : other;
  }

  /**
   * The way that crosses no room casting a spell the route wants a stopper
   * for (`hurtsWithout`), with the gates open as `otherWay` searches, so what
   * kept the plan off it is on it: its walls, and its deadly steps. Every
   * room of the realm casting such a spell is kept out of, not only this
   * route's, or the way round is the next stretch of the same river. One more
   * A*, asked only by a loop's leg (`RouteOptions.withoutStopper`), which the
   * plan then refuses for the stopper.
   */
  private withoutStopper(
    from: RoomId,
    to: RoomId,
    goal: WorldRoom,
    route: Route,
    traveller: Traveller,
    draws: DrawAsk
  ): Route | null {
    const wet = this.stopperRooms(route.hazards ?? []);
    if (wet.size === 0) return null;
    const avoid = new Set([...(traveller.avoid ?? []), ...wet]);
    avoid.delete(to);
    const round = this.search(from, to, goal, { ...traveller, avoid }, true, draws).found;
    if (round === null) return null;
    const other = this.buildRoute(round.cameFrom, to, round.cost, traveller, draws);
    const walls = this.blocksAlong(round.cameFrom, to, traveller);
    return walls.length > 0 ? { ...other, walls } : other;
  }

  /**
   * The wards up against a room's spell for this traveller: the stated ones,
   * and while `Wards` uses them, what the pack casts (`Traveller.usesWards`).
   */
  private wardsUp(hazard: SpellHazard, traveller: Traveller): readonly number[] {
    return wardsUpCarrying(
      hazard,
      traveller.keys,
      traveller.spellsUp,
      traveller.usesWards,
      (spell) => this.index.itemsCasting(spell)
    );
  }

  /** The word a step into `room` wears for what is left of its spell with this pack (`hazardsAlong`). */
  private hazardWord(room: WorldRoom, traveller: Traveller): Pick<RouteStep, 'hazardKind'> {
    const stated = this.index.hazardOf(room, traveller, traveller.ward);
    if (stated === null) return {};
    const left = hazardCarried(stated, traveller.keys, this.wardsUp(stated, traveller));
    const hazardKind = hazardKindOf(left);
    return hazardKind === undefined ? {} : { hazardKind };
  }

  /** Whether an item in the pack casts what stops this spell hurting (`RouteHazard.wardHeld`). */
  private wardHeld(hazard: SpellHazard, traveller: Traveller): boolean {
    const cast = wardsCarried(hazard, traveller.keys, (spell) => this.index.itemsCasting(spell));
    return hurts(hazard) && !hurts(hazardCarried(hazard, traveller.keys, cast));
  }

  /**
   * Every room of the realm casting a spell these hazards want a stopper for
   * (`hurtsWithout`), not only a route's, or the way round is the next stretch
   * of the same river; a passage's at the room its way in lands in. What
   * `withoutStopper` goes round, and what `RouteOptions.dryOf` walls.
   */
  private stopperRooms(hazards: readonly RouteHazard[]): Set<RoomId> {
    const rooms = new Set<RoomId>();
    for (const { id, corridor, first } of hazards.filter(hurtsWithout)) {
      if (corridor !== undefined && first !== undefined) rooms.add(first.room);
      for (const room of this.castingRooms(id)) rooms.add(room);
    }
    return rooms;
  }

  /** The rooms casting a spell. */
  private castingRooms(spell: number): ReadonlySet<RoomId> {
    return this.roomSpells().get(spell) ?? new Set();
  }

  /**
   * Every spell a room casts, with the rooms casting it: one pass over the
   * room table, kept, since the table is read-only after load.
   */
  roomSpells(): ReadonlyMap<number, ReadonlySet<RoomId>> {
    if (this.casting !== null) return this.casting;
    const casting = new Map<number, Set<RoomId>>();
    for (const [id, room] of this.rooms) {
      if (room.spell === undefined) continue;
      const rooms = casting.get(room.spell);
      if (rooms === undefined) casting.set(room.spell, new Set([id]));
      else rooms.add(id);
    }
    this.casting = casting;
    return casting;
  }

  /**
   * The way this character would take if it carried what stops the rooms on
   * it — the second alternative, and the one the reader asked for by name.
   *
   * *I know there is another way, through the Silvermere River, but it needs
   * a log raft* (todo 01). The plan through the slums is 107 steps because
   * the router priced eighty rooms of river against an empty pack; the way
   * down the river is 88 with a raft. `otherWay` cannot find that route — it
   * avoids rooms the plan priced badly, and the plan avoids the river already
   * — so this asks the opposite question: with every item-stopped hazard
   * switched off, where would the search go?
   *
   * Offered only when it is **materially** shorter, by `alternativeMinSteps`
   * (a way two steps shorter is the same way with a corner cut, which the
   * reader asked not to be shown), and only when it actually crosses a room
   * an item would quieten — a route shorter for any other reason would have
   * been the plan. Built on the *equipped* traveller so its steps are priced
   * as the premise says, while `hazards.needs` still names what the pack
   * lacks; never deadly, by `otherWay`'s rule and for its reason. One more
   * A* per route, and only when asked for (`RouteOptions.alternatives`): a
   * loop's leg is walked, not read.
   */
  /**
   * The way that uses an item to teleport, where it is materially shorter.
   *
   * **Off by default, which is the whole of what separates the two kinds of
   * landing the shipped realms hold.** The potion of levitation is the only
   * entrance the Catacombs have, so `route` walks it above as the last resort
   * it is. Paradigm's seven tokens land on rooms — the Pier, Harbor Square,
   * Rhudaur's doors — that the character could perfectly well walk to, so
   * taking one is a *choice* that costs one of five charges, and a router that
   * spent one unasked would quietly burn a player's recalls to save a stroll.
   * So it is offered beside the plan with what it spends named on the step,
   * and the reader decides.
   *
   * Null where the plan already uses one: that is the route, not an
   * alternative to it. And null unless the way found actually invokes
   * something, because a landings-enabled search that took no landing has
   * simply re-found the plan.
   */
  private viaItem(
    from: RoomId,
    to: RoomId,
    goal: WorldRoom,
    route: Route,
    traveller: Traveller,
    draws: DrawAsk
  ): Route | null {
    if (this.index.itemLandings().length === 0) return null;
    if (route.steps.some((step) => step.invoke !== undefined)) return null;
    /*
     * A landing route is at least one step, so the most this could ever save
     * is one short of the plan's own length — and below `alternativeMinSteps`
     * that is refused at the bottom of this function anyway. Checked *before*
     * the search rather than after it, because the panel asks for alternatives
     * on every route it draws and most routes are short: without this, every
     * one of them paid a full extra A* to be told what its step count already
     * settled.
     */
    if (route.steps.length - 1 < tuning().world.alternativeMinSteps) return null;
    const found = this.search(from, to, goal, traveller, false, draws, true).found;
    if (found === null) return null;
    const other = this.buildRoute(found.cameFrom, to, found.cost, traveller, draws);
    if (!other.steps.some((step) => step.invoke !== undefined)) return null;
    if (route.steps.length - other.steps.length < tuning().world.alternativeMinSteps) return null;
    // By `carrying`'s own rule: a shorter way through a room that is expected
    // to kill the character is not an offer.
    return deadlyAlong(other) ? null : other;
  }

  private carrying(
    from: RoomId,
    to: RoomId,
    goal: WorldRoom,
    route: Route,
    traveller: Traveller,
    draws: DrawAsk
  ): Route | null {
    const priced = traveller.hazard;
    if (priced === undefined) return null;
    // The items that would take more off a room's spell than the pack does, once a room.
    const kits = new Map<WorldRoom, number[]>();
    const kitFor = (room: WorldRoom): number[] => {
      const held = kits.get(room);
      if (held !== undefined) return held;
      const hazard = this.index.hazardOf(room, traveller, traveller.ward);
      const up = hazard === null ? [] : this.wardsUp(hazard, traveller);
      const kit =
        hazard === null || hazardAvoided(hazard, traveller.keys, up)
          ? []
          : hazardStoppers(hazardCarried(hazard, traveller.keys, up), 'fails');
      kits.set(room, kit);
      return kit;
    };
    const quietened = (room: WorldRoom): boolean => kitFor(room).length > 0;
    const equipped: Traveller = {
      ...traveller,
      hazard: (room, carrying) => {
        const kit = kitFor(room);
        return kit.length === 0
          ? priced(room, carrying)
          : priced(room, packWith(carrying, traveller.keys, kit));
      }
    };
    const found = this.search(from, to, goal, equipped, false, draws).found;
    if (found === null) return null;
    const other = this.buildRoute(found.cameFrom, to, found.cost, equipped, draws);
    if (route.steps.length - other.steps.length < tuning().world.alternativeMinSteps) return null;
    if (deadlyAlong(other)) return null;
    const crosses = other.steps.some((step) => {
      const room = this.rooms.get(step.to);
      return room !== undefined && quietened(room);
    });
    return crosses ? other : null;
  }

  /**
   * A way that is materially different from the plan — `Route.another`.
   *
   * The plan's own edges are priced `anotherWayPenalty` times over
   * (`Traveller.penalised`, read in `stepCost`) and the search asked again:
   * a soft penalty rather than a pruning, because pruning would refuse every
   * way that shares one bridge with the plan, and a penalty lets the search
   * reuse the plan exactly where leaving it costs more than it saves. What
   * comes back is priced again without the penalty, so its `cost` is what
   * walking it would cost and not what the search paid to find it.
   *
   * Offered when at least `alternativeMinSteps` of its rooms are not on the
   * plan — a corner cut is the plan again — and it is no more than
   * `anotherWayLonger` longer, because a way that differs is expected to be
   * dearer (that is why it was not the plan) and past some point it is a tour
   * rather than a choice. Never walled or deadly, and never for a plan that
   * is, which `otherWay` asks round already; never through a draw, whose
   * steps are priced by a solve this repricing does not repeat; never for a
   * plan that spends an item, which is the last resort and has no variations.
   * One more A* per route planned for a reader, and none for a short one.
   */
  private another(
    from: RoomId,
    to: RoomId,
    goal: WorldRoom,
    route: Route,
    traveller: Traveller,
    draws: DrawAsk
  ): Route | null {
    const { alternativeMinSteps, wallCost } = tuning().world;
    const { anotherWayLonger } = routePrices(traveller.prices);
    if (draws) return null;
    if (route.steps.length < alternativeMinSteps) return null;
    if (route.cost >= wallCost) return null;
    if (route.steps.some((step) => step.deadly === true || step.invoke !== undefined)) return null;
    const penalised = new Set(route.steps.map((step) => `${step.from}|${step.to}`));
    const found = this.search(from, to, goal, { ...traveller, penalised }, false, false).found;
    if (found === null) return null;
    const cost = this.costAlong(found.cameFrom, to, traveller);
    if (cost >= wallCost) return null;
    const other = this.buildRoute(found.cameFrom, to, cost, traveller, false);
    const onPlan = new Set(route.steps.map((step) => step.to));
    const fresh = other.steps.filter((step) => !onPlan.has(step.to)).length;
    if (fresh < alternativeMinSteps) return null;
    if (other.steps.length > route.steps.length * (1 + anotherWayLonger)) return null;
    return deadlyAlong(other) ? null : other;
  }

  /**
   * The most direct way beside a plan (`Route.direct`, todo 145): the fewest
   * moves, offered whenever the plan takes more (the user, 2026-10-23); a
   * different way (`another`) with the same steps is dropped for it. The
   * search stops short of the plan's length, so a short plan costs little.
   */
  private direct(from: RoomId, to: RoomId, route: Route, traveller: Traveller): Route | null {
    // A walk, whatever the plan is: a draw's own moves are in what it has to beat.
    return this.fewestMoves(from, to, traveller, Math.ceil(movesOf(route.steps)));
  }

  /**
   * The fewest moves this traveller can walk to `to`, where that is fewer
   * than `under`: doors, keys and level gates judged as for a plan, the lair,
   * run and spell prices left out, no item spent and no draw taken
   * (`countsMoves`). Priced again on the traveller as it stands, and marked
   * `fewest`. The navigation
   * engine asks it holding the keys the realm names (`RouteOptions.fewest`,
   * `plan.ts` › `directOffer`).
   */
  private fewestMoves(from: RoomId, to: RoomId, traveller: Traveller, under: number): Route | null {
    const goal = this.rooms.get(to);
    if (goal === undefined || !this.rooms.has(from) || under < 2) return null;
    const found = this.search(
      from,
      to,
      goal,
      countingMoves(traveller),
      false,
      false,
      false,
      under - 1
    ).found;
    if (found === null) return null;
    const cost = this.costAlong(found.cameFrom, to, traveller);
    const other = this.buildRoute(found.cameFrom, to, cost, traveller, false);
    return other.steps.length > 0 && movesOf(other.steps) < under
      ? { ...other, fewest: true }
      : null;
  }

  /**
   * A traveller as one search prices its steps: what does not change from one
   * way to the next, read once, and the traveller's own functions answered
   * once a room, for the whole ask where there is one (`asking`).
   */
  private pricing(traveller: Traveller, openGates: boolean): Pricing {
    const realm = this.flatRooms();
    const memo = this.memo;
    const ofRoom = <T>(ask: ((room: WorldRoom) => T) | undefined): RoomAnswers<T> | null =>
      ask === undefined ? null : (memo?.ofRoom(ask, realm) ?? new RoomAnswers(ask, realm));
    const run = traveller.runDeath;
    return {
      traveller,
      openGates,
      discount: this.discountFor(traveller),
      realm,
      sought: ofRoom(traveller.sought),
      danger: ofRoom(traveller.danger),
      hazard: ofRoom<number | null>(traveller.hazard),
      runDeath:
        run === undefined ? null : (memo?.ofMove(run, realm) ?? new MoveAnswers(run, realm)),
      unseen: traveller.unseen
    };
  }

  /** Every item id the realm demands on an exit and names — built once. */
  namedExitItems(): readonly number[] {
    if (this.exitItems !== null) return this.exitItems;
    const ids = new Set<number>();
    for (const room of this.rooms.values()) {
      for (const exit of room.exits) {
        for (const id of itemsDemanded(exit.requirement ?? null)) {
          if ((this.index.item(id)?.name.trim() ?? '').length > 0) ids.add(id);
        }
      }
    }
    this.exitItems = [...ids];
    return this.exitItems;
  }

  /**
   * What a found path costs this traveller, priced plainly — the honest
   * figure for a search that ran under a penalty (`another`).
   */
  private costAlong(
    cameFrom: Map<RoomId, { prev: RoomId; exit: Edge }>,
    to: RoomId,
    traveller: Traveller
  ): number {
    const pricing = this.pricing(traveller, false);
    let cost = 0;
    let cursor = to;
    while (cameFrom.has(cursor)) {
      const { prev, exit } = cameFrom.get(cursor)!;
      const into = pricing.realm.numbers.get(cursor) ?? -1;
      if (isPinned(exit)) cost += this.pinnedCost(pricing, exit) ?? 0;
      else
        cost += this.stepCost(pricing, prev, exit, into, this.spends.has(exit as PortalExit)) ?? 0;
      cursor = prev;
    }
    return cost;
  }

  /**
   * Every scatter door in the realm, by the spell that draws — built once.
   *
   * Structure only, so it survives every traveller: which rooms hold a door,
   * and what each door draws from. What a door *costs* is asked at the sweep,
   * because that is the half a character changes.
   */
  private scatterDoors(): ReadonlyMap<number, ScatterSpell> {
    if (this.draws !== null) return this.draws;
    const found = new Map<number, ScatterSpell>();
    for (const [at, room] of this.rooms) {
      // A room command's draw is a door too (format 73): `jump west` off the bridge.
      for (const exit of [...room.exits, ...this.portalsFrom(at)]) {
        const landing = exit.requirement?.landing;
        if (landing === undefined || exit.requirement?.spellEffect !== 'scatters') continue;
        let spell = found.get(landing.spell);
        /*
         * One spell, one draw. `landingOf` takes the map from the exit where
         * the spell states no `TeleportMap`, so one spell fired from two maps
         * would fold two different room sets under one id — and the mean would
         * then be taken over one map's rooms while the chip named the other's.
         * No spell in either shipped realm does it (`WorldGraph.*.test.ts` walks
         * the survey); a realm that did would have the spell dropped rather
         * than priced against the wrong rooms.
         */
        if (spell !== undefined && !sameLanding(spell.landing, landing)) {
          found.delete(landing.spell);
          continue;
        }
        if (spell === undefined) {
          /*
           * The rooms the roll can produce that the realm actually holds. A
           * range is `MinBase`–`MaxBase` and nothing promises every number in
           * it is a room — the mean has to be over the outcomes that exist, or
           * a range with a hole in it is priced as though a draw could land
           * the character nowhere.
           */
          const held = landingShares(landing).filter(({ id }) => this.rooms.has(id));
          const total = held.reduce((sum, { share }) => sum + share, 0);
          if (held.length === 0 || total <= 0) continue;
          const rooms = held.map(({ id }) => id);
          const shares = held.map(({ share }) => share / total);
          found.set(landing.spell, (spell = { landing, rooms, shares, doors: [] }));
        }
        spell.doors.push({ at, exit });
      }
    }
    this.draws = found;
    return found;
  }

  /**
   * What it costs to reach each of `wanted` from one room, and in how many
   * moves — `sweepBack` walked forwards, for the errand solver (todo 01).
   *
   * Dijkstra rather than the A* beside it, because the question has many
   * destinations and one origin: the errand wants a whole row of the distance
   * table and a heuristic aimed at one goal cannot settle the others on the
   * way. It stops the moment every room asked about is settled, which is what
   * keeps it to roughly the price of one route to the furthest of them.
   *
   * **Two figures per room, and they are not the same figure.** The cost is
   * the router's own — the lair, the room's spell, the door graded against
   * this character — and is what the order is chosen by; the moves are how
   * many times a player presses a direction along that same cheapest way, and
   * are what the card prints. `scatterMoves` draws exactly this distinction
   * for exactly this reason.
   *
   * **A wall is walked here, unlike in `sweepBack`**, and the difference is
   * what the figure is for. That sweep feeds an expectation of moves, and a
   * hundred thousand inside that arithmetic is not a number of moves. This
   * feeds a plan — the same plan `route` makes, which walks a door it cannot
   * force when there is no other way and says so on the panel. Excluding them
   * was tried first and took four of Paradigm's eleven multi-item steps'
   * orders away with it, PhoenixQuest's own included: the quartz is behind the
   * keep's three doors and the cave roots behind the iron door, both of them
   * *routable* and both reported as no way there. So a wall is priced, which
   * orders a walk crossing two of them behind one crossing none, and what the
   * way itself wants is planned by the navigation engine.
   */
  sweepTo(
    from: RoomId,
    wanted: ReadonlySet<RoomId>,
    traveller: Traveller
  ): Map<RoomId, { cost: number; moves: number }> {
    const swept = this.sweepOnce(from, wanted, traveller);
    const towned = swept.byTown;
    if ((traveller.preferred?.size ?? 0) === 0 || towned.size === 0) return swept.found;
    // A town taken only for the saved routes past it is not walked (`searchTowns`).
    const plain = this.sweepOnce(from, towned, withoutSaved(traveller));
    const onFoot = new Set([...plain.found.keys()].filter((room) => !plain.byTown.has(room)));
    if (onFoot.size === 0) return swept.found;
    const walked = this.sweepOnce(from, onFoot, withoutTowns(traveller)).found;
    // Nearest first, as one sweep settles them.
    return new Map([...swept.found, ...walked].sort(([, a], [, b]) => a.cost - b.cost));
  }

  /** One sweep of `sweepTo`, and the rooms of `wanted` it reached by a `sys go` town. */
  private sweepOnce(
    from: RoomId,
    wanted: ReadonlySet<RoomId>,
    traveller: Traveller
  ): { found: Map<RoomId, { cost: number; moves: number }>; byTown: Set<RoomId> } {
    const found = new Map<RoomId, { cost: number; moves: number }>();
    const byTown = new Set<RoomId>();
    const flat = this.flatRooms();
    const start = flat.numbers.get(from);
    // By room number (`flatRealm.ts`): the cheapest way found to each room and its moves.
    const best = new Float64Array(flat.ids.length).fill(Infinity);
    const moves = new Int32Array(flat.ids.length);
    const towned = new Uint8Array(flat.ids.length);
    const settled = new Uint8Array(flat.ids.length);
    let settledRooms = 0;
    // A room the realm does not join to `from` is never settled, and waiting on one swept the
    // whole of what the character can reach (2026-10-02: the gear upgrades' shops, every brief).
    const outstanding = new Set([...wanted].filter((id) => this.joined(from, id, traveller)));
    const open = new CostHeap();
    if (start !== undefined) {
      best[start] = 0;
      open.push(0, start);
    }
    const ceiling = tuning().world.errandSweepRooms;
    const pricing = this.pricing(traveller, false);
    // The `sys go` towns, as `search` takes them, so a shop is ranked by the walk that goes there.
    for (const exit of this.sysGoWays.of(traveller.sysGo)) {
      const next = flat.numbers.get(roomId(exit.map, exit.room));
      if (next === undefined || next === start) continue;
      const price = this.stepCost(pricing, from, exit, next);
      if (price === null || price >= best[next]!) continue;
      best[next] = price;
      moves[next] = 1;
      towned[next] = 1;
      open.push(price, next);
    }

    while (open.size > 0 && outstanding.size > 0 && settledRooms < ceiling) {
      this.spend();
      const at = open.pop();
      if (settled[at] === 1) continue;
      settled[at] = 1;
      settledRooms += 1;
      const id = flat.ids[at]!;
      const cost = best[at]!;
      const step = moves[at]!;
      if (outstanding.delete(id)) {
        found.set(id, { cost, moves: step });
        if (towned[at] === 1) byTown.add(id);
      }
      const ways = flat.ways[at]!;
      const leads = flat.leads[at]!;
      for (let way = 0; way < ways.length; way += 1) {
        const exit = ways[way]!;
        /*
         * A draw is not an edge — the character picks the door and the realm
         * picks the room — and an errand is a walk somebody follows with a
         * list in front of them. `scatterCosts` is the reader that reasons
         * about one; this is not it.
         */
        if (exit.requirement?.spellEffect === 'scatters') continue;
        const next = leads[way]!;
        if (next === -1 || settled[next] === 1) continue;
        const price = this.stepCost(pricing, id, exit, next);
        if (price === null) continue;
        const tentative = cost + price;
        if (tentative >= best[next]!) continue;
        best[next] = tentative;
        moves[next] = step + 1;
        towned[next] = towned[at]!;
        open.push(tentative, next);
      }
      // And the ways walked one fixed way from here, as `search` takes them.
      for (const edge of this.pins().from.get(id) ?? []) {
        const next = flat.numbers.get(edge.to);
        if (next === undefined || settled[next] === 1) continue;
        const price = this.pinnedCost(pricing, edge);
        if (price === null || cost + price >= best[next]!) continue;
        best[next] = cost + price;
        moves[next] = step + edge.steps.length;
        towned[next] = towned[at]!;
        open.push(cost + price, next);
      }
    }
    return { found, byTown };
  }

  /**
   * What it costs each of `wanted` to reach any of `seeds`, walking backwards.
   *
   * Dijkstra over the ways into each room (`FlatRealm.waysIn`), stopped the moment every room asked about has
   * been settled — which is what keeps it cheap: the rooms asked about are a
   * scatter's landings, they sit inside the maze the scatter closes, and a
   * sweep seeded from the doors of that maze settles all of them in a few
   * rungs. A sweep that cannot settle one exhausts what it can reach and that
   * room is left out, which reads as *there is no way from there*, which is
   * what it is.
   *
   * Bounded by `tuning.world.scatterSweepRooms` as well, for a realm this
   * client has never seen: over the bound the answer is *not known* rather
   * than a figure, and a scatter nobody could price is one the router does not
   * offer. An over-estimate refuses an option; it never invents a way.
   */
  sweepBack(
    seeds: ReadonlyMap<RoomId, number>,
    wanted: ReadonlySet<RoomId>,
    traveller: Traveller,
    /**
     * Whether a wall is a number to add or a way that is not there.
     *
     * The distinction `sweepTo` draws, in the other direction and for the same
     * reason: what the figure is *for* decides. A scatter's expectation is a
     * count of moves and `wallCost` inside it is not one, so that reader leaves
     * the room unpriced. A detour is a plan — the same plan `route` makes,
     * which walks a door it cannot force when there is no other way and says so
     * — so this reader prices it, and a counter whose way onward crosses one is
     * ranked behind the others rather than reported as nowhere.
     */
    priceWalls = false
  ): Map<RoomId, number> {
    const flat = this.flatRooms();
    // By room number (`flatRealm.ts`), and the rooms a way was first found from, in that order.
    const best = new Float64Array(flat.ids.length).fill(Infinity);
    const settled = new Uint8Array(flat.ids.length);
    const reached: number[] = [];
    const open = new CostHeap();
    for (const [id, cost] of seeds) {
      const seed = flat.numbers.get(id);
      if (seed === undefined) continue;
      best[seed] = cost;
      open.push(cost, seed);
    }
    const outstanding = new Set(wanted);
    for (const id of seeds.keys()) outstanding.delete(id);
    const ceiling = tuning().world.scatterSweepRooms;
    let settledRooms = 0;
    const pricing = this.pricing(traveller, false);

    while (open.size > 0 && outstanding.size > 0 && settledRooms < ceiling) {
      this.spend();
      const at = open.pop();
      if (settled[at] === 1) continue;
      settled[at] = 1;
      settledRooms += 1;
      outstanding.delete(flat.ids[at]!);
      const cost = best[at]!;
      for (const { from, exit } of flat.waysIn[at]!) {
        if (settled[from] === 1) continue;
        const price = this.stepCost(pricing, flat.ids[from]!, exit, at);
        /*
         * **A wall is not a number of moves.** The router walks one when
         * nothing else leads anywhere, and says so on the plan — but what this
         * sweep feeds is an expectation the reader sees as *about ten more
         * moves*, and `wallCost` inside that arithmetic made the gloomy maze
         * answer 201,050. The two figures are not in the same units. So the
         * solve declines to build a gamble on a door this character cannot
         * open or a room expected to kill it, and the scatter is left
         * unpriced — which the router then does not offer, so a destination
         * reachable *only* through such a maze is reported unreachable rather
         * than priced in the wrong units. Refusing an option, never inventing
         * one; and the refusal cannot name the gate, because the gate is
         * inside a maze no plan was ever going to hold the steps of.
         *
         * A corridor the server refused this session prices at `wallCost` too
         * and is excluded by the same test, which is the right answer for the
         * same reason: this session cannot walk it.
         */
        if (price === null || (!priceWalls && price >= tuning().world.wallCost)) continue;
        const tentative = cost + price;
        if (tentative >= best[from]!) continue;
        if (best[from] === Infinity) reached.push(from);
        best[from] = tentative;
        open.push(tentative, from);
      }
    }
    // The seeds first, as they were handed in, then each room in the order a way was found from it.
    const costs = new Map<RoomId, number>(seeds);
    for (const id of seeds.keys()) {
      const seed = flat.numbers.get(id);
      if (seed !== undefined) costs.set(id, best[seed]!);
    }
    for (const room of reached) costs.set(flat.ids[room]!, best[room]!);
    return costs;
  }

  /**
   * What stepping through each scatter is expected to cost, all the way to `to`.
   *
   * **The one piece of arithmetic in this file that is not a shortest path**,
   * because a draw is not a choice: from a room with a scatter door the
   * character picks the door and the realm picks the room. So the quantity is
   * an expectation over an optimal policy, and it satisfies
   *
   * ```
   * V(l) = min( D(l), min over spells s of [ B(s, l) + E(s) ] )
   * E(s) = mean over l in landings(s) of V(l)
   * ```
   *
   * where `D(l)` is the cost from `l` to the goal taking no draw at all and
   * `B(s, l)` is the cost from `l` of reaching a door of `s` and stepping
   * through it. Both are shortest paths — one sweep from the goal and one per
   * spell from its doors — which leaves a fixed point over **as many unknowns
   * as the realm has scattering spells**: six in each shipped realm, five of
   * them the asylum's. Every path from a room either reaches the goal without
   * a draw or takes a first one, so the pair above is exact rather than an
   * estimate, and the mean is over the landings the realm holds.
   *
   * **Solved upward from zero, never downward from infinity.** A mean over a
   * set holding one unreachable landing is infinite, so the pessimistic
   * iteration never takes its first step and every scatter in the realm reads
   * as *no way*: it is a fixed point, just not the least one. From zero the
   * iterates rise to the true value, which is the standard reading for a
   * stochastic shortest path and the one a Monte-Carlo control agrees with
   * (`WorldGraph.*.test.ts`: 20,000 plays of the asylum, 10.007 moves against a
   * solved 10).
   *
   * Kept per goal and traveller, the door sweeps per traveller (`solved`,
   * `doorSweeps`). Spells whose expectation did not converge to a
   * finite figure are left out, so a door nobody could price is a door the
   * router does not offer.
   */
  private scatterCosts(
    to: RoomId,
    traveller: Traveller,
    ask: DrawAsk = true
  ): ReadonlyMap<number, number> {
    const near = typeof ask === 'object' ? ask : null;
    const spells = near === null ? this.scatterDoors() : this.nearDoors(near);
    if (spells.size === 0) return EMPTY_COSTS;
    /*
     * The draws a found way passed are keyed by their ids alone, never by the
     * way's cost: a loop's draft asks hundreds of legs past the same vine
     * bridge, and a key holding each leg's cost missed every time and pushed
     * the realm-wide solves out of the cache. Soul's 18-stop boss loop held
     * main 73 seconds (2026-12-19 UTC).
     */
    const drawn = near === null ? null : [...spells.keys()].join(',');
    const key = drawn === null ? to : `${to}|${drawn}`;
    const kept = this.solved.get(key, traveller);
    if (kept !== undefined) return kept;

    const landings = near === null ? this.scatterLandings() : landingsOf(spells);

    // `D`: the goal, reached without ever taking a draw.
    const plain = this.sweepBack(new Map([[to, 0]]), landings, traveller, false);

    // `B`: the cheapest door of each spell, and what stepping through it costs.
    const reach = this.doorCosts(traveller, drawn === null ? null : { key: drawn, spells });

    /*
     * **Can the goal happen at all from here, allowing draws.**
     *
     * The iteration below climbs from zero, so a scatter nothing can reach the
     * goal through does not settle at infinity — it rises by a step a round
     * for ever, and a round ceiling would then hand back a large number as
     * though it were an expectation. Measured: a route from the Great Library
     * to a marsh road on another map, which no way in the realm connects, came
     * back as a plan that walked into the Warped Asylum and waited.
     *
     * So the landings are first asked the much weaker question — is there any
     * sequence at all, plain moves and lucky draws together, that ends at the
     * goal. That is a least fixed point and it seeds itself on the landings a
     * plain walk already reaches, which is exactly the base case the value
     * iteration needs and the asylum has: one of the nine padded cells *is*
     * the old man's. A spell with a landing that cannot is left unpriced, and
     * the router does not offer it.
     */
    const possible = new Set<RoomId>();
    for (const spell of spells.values()) {
      for (const landing of spell.rooms) {
        if (Number.isFinite(plain.get(landing) ?? Infinity)) possible.add(landing);
      }
    }
    for (let round = 0; round <= spells.size; round += 1) {
      let grew = false;
      for (const [id, spell] of spells) {
        // A draw whose every outcome is a dead end leads nowhere, however
        // easily its door is reached.
        if (!spell.rooms.some((landing) => possible.has(landing))) continue;
        const costs = reach.get(id);
        if (costs === undefined) continue;
        for (const other of spells.values()) {
          for (const landing of other.rooms) {
            if (possible.has(landing)) continue;
            if (!Number.isFinite(costs.get(landing) ?? Infinity)) continue;
            possible.add(landing);
            grew = true;
          }
        }
      }
      if (!grew) break;
    }

    const expectation = new Map<number, number>();
    for (const [id, spell] of spells) {
      if (!reach.has(id)) continue;
      if (spell.rooms.every((landing) => possible.has(landing))) expectation.set(id, 0);
    }
    const { scatterRounds, scatterTolerance } = tuning().world;
    const moved = new Map<number, number>();
    for (const id of expectation.keys()) moved.set(id, Infinity);
    for (let round = 0; round < scatterRounds; round += 1) {
      let worst = 0;
      for (const [id, spell] of spells) {
        if (!expectation.has(id)) continue;
        let total = 0;
        for (const [index, landing] of spell.rooms.entries()) {
          let value = plain.get(landing) ?? Infinity;
          for (const [other, costs] of reach) {
            const priced = expectation.get(other);
            if (priced === undefined) continue;
            const door = costs.get(landing);
            if (door === undefined) continue;
            value = Math.min(value, door + priced);
          }
          total += value * spell.shares[index]!;
        }
        // The mean over the landings at their shares: a range's are equal, a roll table's stated.
        const next = total;
        /*
         * `Infinity - Infinity` is `NaN`, and `NaN < tolerance` is false for
         * ever — so a spell that reaches infinity (the reachability gate above
         * admits one whose only way on is through a draw with a dead end of
         * its own) held `worst` at `NaN` and spent every round of the ceiling
         * on a figure that had already settled. Its own movement is recorded
         * as settled, since it is; the filter below drops it for not being
         * finite, which is the half actually doing the work.
         */
        const before = expectation.get(id)!;
        const step = Number.isFinite(next) && Number.isFinite(before) ? Math.abs(next - before) : 0;
        moved.set(id, step);
        worst = Math.max(worst, step);
        expectation.set(id, next);
      }
      if (worst < scatterTolerance) break;
    }

    /*
     * **Only the figures that stopped moving.** The iteration climbs from
     * zero, so a scatter with no way through rises by a step a round for
     * ever and the ceiling would hand that back as though it were an
     * expectation — a guess wearing a decimal point. Per spell rather than
     * for the set, because they are only coupled where one maze's door is
     * inside another's: the asylum's five settle whatever the gloomy maze on
     * the other side of the realm is doing.
     */
    const costs = new Map<number, number>();
    for (const [id, value] of expectation) {
      if (Number.isFinite(value) && (moved.get(id) ?? Infinity) < scatterTolerance) {
        costs.set(id, value);
      }
    }
    this.solved.set(key, traveller, costs);
    return costs;
  }

  /** The draws `near` names, as `scatterDoors` holds them. */
  private nearDoors(near: DrawsNear): ReadonlyMap<number, ScatterSpell> {
    const all = this.scatterDoors();
    const out = new Map<number, ScatterSpell>();
    for (const id of near.only) {
      const spell = all.get(id);
      if (spell !== undefined) out.set(id, spell);
    }
    return out;
  }

  /**
   * The draws a search found a door of, popped or not, that might undercut
   * the way it arrived by: the cost to the nearest door and a bound on the
   * walk on from the landings, at their shares, come under it. The walk on
   * from a landing costs at least the search's own fewest moves, and at least
   * the way's cost less what reaching that landing cost, since no way through
   * it beats the cheapest: a draw back toward the start never passes.
   */
  private doorsBelow(best: Float64Array, cost: number, bound: (room: number) => number): number[] {
    const numbers = this.flatRooms().numbers;
    const below: number[] = [];
    for (const [id, spell] of this.scatterDoors()) {
      let door = Infinity;
      for (const { at } of spell.doors) {
        door = Math.min(door, best[numbers.get(at) ?? -1] ?? Infinity);
      }
      if (door >= cost) continue;
      let after = 0;
      for (const [index, landing] of spell.rooms.entries()) {
        const at = numbers.get(landing);
        const on = at === undefined ? Infinity : Math.max(bound(at), cost - best[at]!);
        after += on * spell.shares[index]!;
      }
      if (door + after < cost) below.push(id);
    }
    return below;
  }

  /** Every room a scatter lands in. */
  private scatterLandings(): ReadonlySet<RoomId> {
    this.landed ??= landingsOf(this.scatterDoors());
    return this.landed;
  }

  /**
   * `B` of `scatterCosts`: from each landing, the cost of reaching a door of
   * each spell and stepping through it. Seeded at the doors, so no goal moves
   * it, and kept per traveller: every spell's in `doorSweeps`, the draws a
   * found way passed (`DrawsNear`) by their ids in `nearSweeps`, so a draft's
   * many draw sets never push out the realm-wide sweep.
   */
  private doorCosts(
    traveller: Traveller,
    near: { key: string; spells: ReadonlyMap<number, ScatterSpell> } | null = null
  ): ReadonlyMap<number, Map<RoomId, number>> {
    if (near !== null) {
      const kept = this.nearSweeps.get(near.key, traveller);
      if (kept !== undefined) return kept;
      const reach = this.doorSweepsOf(near.spells, landingsOf(near.spells), traveller);
      this.nearSweeps.set(near.key, traveller, reach);
      return reach;
    }
    const kept = this.doorSweeps.get(null, traveller);
    if (kept !== undefined) return kept;
    const reach = this.doorSweepsOf(this.scatterDoors(), this.scatterLandings(), traveller);
    this.doorSweeps.set(null, traveller, reach);
    return reach;
  }

  /** From each of `spells`' landings, the cost of reaching one of its doors and stepping through. */
  private doorSweepsOf(
    spells: ReadonlyMap<number, ScatterSpell>,
    landings: ReadonlySet<RoomId>,
    traveller: Traveller
  ): Map<number, Map<RoomId, number>> {
    const reach = new Map<number, Map<RoomId, number>>();
    const pricing = this.pricing(traveller, false);
    for (const [id, spell] of spells) {
      const seeds = new Map<RoomId, number>();
      for (const { at, exit } of spell.doors) {
        const price = this.stepCost(pricing, at, exit, -1);
        // A wall is not a number of moves: a fall that could kill keeps the door shut.
        if (price === null || price >= tuning().world.wallCost) continue;
        if (price < (seeds.get(at) ?? Infinity)) seeds.set(at, price);
      }
      if (seeds.size === 0) continue;
      reach.set(id, this.sweepBack(seeds, landings, traveller, false));
    }
    return reach;
  }

  /**
   * What a step's exit hands to the dice, where it does — the step's own half
   * of `scatterCosts`.
   *
   * Absent for every ordinary step, and absent too for a scatter the solve
   * could not price: the search never relaxes one of those, so a step wearing
   * a landing and no figure would be a plan claiming a way nothing measured.
   */
  private scatterOn(
    exit: WorldExit | PortalExit,
    to: RoomId,
    traveller: Traveller,
    useDraws: DrawAsk
  ): { scatter?: RouteScatter } {
    if (!useDraws || exit.requirement?.spellEffect !== 'scatters') return {};
    const landing = exit.requirement.landing;
    if (landing === undefined) return {};
    // Priced, so the step is only carried where the search actually had a
    // figure to relax the goal with — and then said in moves, which is a
    // different number. See `scatterMoves`.
    const priced = this.scatterCosts(to, traveller, useDraws).get(landing.spell);
    const rooms = this.scatterDoors().get(landing.spell)?.rooms.length;
    if (priced === undefined || rooms === undefined) return {};
    /*
     * A draw the search relaxed carries its mark. Without it the step
     * reads as a way into its `to`, which is the goal: the Bridge's `jump
     * west` (1/178–1/180) read as a portal into the Fortress's 15/335 and
     * every area past the Silver River, so no river room was entered and no
     * raft asked for (`roomsEntered`). The moves solve walls what the priced
     * one does, with one case apart: a door priced at `wallCost` on a saved
     * route, which the priced solve discounts under the wall and the moves
     * solve (no saved routes) walls. There the priced figure stands in.
     */
    const moves = this.scatterMoves(to, traveller, useDraws).get(landing.spell) ?? priced;
    return { scatter: { landing, rooms, moves } };
  }

  /**
   * What a draw costs in **moves**, which is not what it costs the router.
   *
   * `scatterCosts` solves in the A*'s own units, so a lair on the way prices
   * into it: measured on the asylum against a level-20 traveller whose padded
   * cells cost 40% of the bar a pass, the solve answered 19.7 where the walk
   * is nine moves. That is the right number for choosing between routes and
   * the wrong one to put in front of a reader under the word *moves* — the
   * chip would have overstated the wandering twofold, and the route's own
   * `cost` is already on the panel for the priced figure.
   *
   * So the reader's figure is the same solve with nothing priced but the
   * steps (`countsMoves`), for **this traveller**, over the same draws: the
   * doors, keys, levels and falls it judges are the priced solve's own. It was
   * solved once for nobody, realm-wide, and nobody opens a door: the walk on
   * from the Silver River crosses a picklock-16 door (7/1262), so the figure
   * was missing for every character and `scatterOn` dropped the step's mark.
   * Kept with the priced solve, by goal and traveller (`solved`).
   */
  private scatterMoves(
    to: RoomId,
    traveller: Traveller,
    ask: DrawAsk
  ): ReadonlyMap<number, number> {
    return this.scatterCosts(to, countingMoves(traveller), ask);
  }

  /**
   * A step along a route the player saved costs a fraction of an ordinary one.
   *
   * The cross-map heuristic drops to the same fraction while any route is
   * preferred, because the one edge it stands for may be a preferred one: a
   * heuristic above the cheapest possible step is no longer admissible, and A*
   * would pop the goal before the cheaper way had been relaxed.
   */
  private discountFor(traveller: Traveller): number {
    return traveller.preferred !== undefined && traveller.preferred.size > 0
      ? tuning().world.preferredStepCost
      : 1;
  }

  /**
   * What one move costs this traveller, or `null` where it cannot be made.
   *
   * **One arithmetic, three readers.** It lived inside the A*'s inner loop,
   * and the scatter solve has to price the same moves the same way or its
   * answer is about a different realm — a backward sweep that charged nothing
   * for a lair the forward search walls would report a way out of the asylum
   * that the plan then refuses to walk.
   *
   * `into` is `null` for a draw, whose room nobody knows: what waits in it
   * cannot be priced, and pricing the *destination's* lair there would charge
   * the old man's cell to every step of the maze. The rest of the price — the
   * gate, the portal's surcharge, a corridor the server refused this session —
   * is a fact about the move and is charged either way.
   */
  private stepCost(
    pricing: Pricing,
    from: RoomId,
    exit: WorldExit | PortalExit,
    entered: number,
    invoked = false
  ): number | null {
    // An exit a pinned way guards is taken only as part of it: alone, it can send you anywhere.
    if (this.pins().only.has(exit as WorldExit)) return null;
    if (this.shutPortal(pricing, from, exit, entered)) return null;
    return this.priceStep(pricing, from, exit, entered, invoked);
  }

  /** What one move costs this traveller, with no regard for pinned ways (`stepCost`). */
  private priceStep(
    pricing: Pricing,
    from: RoomId,
    exit: WorldExit | PortalExit,
    /** The number of the room stepped into (`flatRealm.ts`), -1 for a draw, which lands in none. */
    entered: number,
    /**
     * Whether this step is an item being used rather than a move being made,
     * in which case it pays `itemLandingCost` **instead of** the portal's own
     * surcharge. A room script's teleport is scenery anybody may walk through
     * as often as they like; this spends a charge somebody has to replace, and
     * pricing the two the same would have the router burn a recall token to
     * save four rooms of walking.
     */
    invoked = false
  ): number | null {
    const { traveller, openGates, discount } = pricing;
    const into = entered === -1 ? null : pricing.realm.rooms[entered]!;
    if (into !== null && !openGates && ranFrom(traveller, into)) return null;
    if (
      into !== null &&
      traveller.walled !== undefined &&
      traveller.walled.size > 0 &&
      traveller.walled.has(roomId(into.map, into.room))
    )
      return null;
    /*
     * **A draw costs a move here, whatever it costs everywhere else.**
     * `edgePenalty` walls one, and that is the right answer for every reader
     * that wants to arrive in a particular room — you cannot use it to. The
     * router is the one reader that is not asking that: it has solved what
     * stepping through is worth (`scatterCosts`) and is pricing the *move*,
     * which is one move like any other. Charging the wall here as well priced
     * the way into the Warped Asylum at 275,000 steps and put the plan's cost
     * above the figure that makes a route report itself as crossing a wall.
     */
    const requirement = standingRequirement(exit.requirement, from, exit.direction, traveller);
    // A room command's draw keeps its own gates, a fare or an item (format 73). A
    // script's draw keeps its fall (format 95), which walls the moves solve too.
    const priced =
      this.usesSpent(exit, traveller) !== null
        ? null
        : requirement?.spellEffect === 'scatters' && requirement.kind !== 'text'
          ? hitCost(requirement, traveller)
          : edgePenalty(requirement, traveller);
    // A gate held open is still the worst edge on the map, so the path this
    // finds is the one that was *nearly* walkable rather than a detour
    // through every locked door in the realm.
    const walled = priced === null ? (openGates ? tuning().world.wallCost : null) : priced;
    if (walled === null) return null;
    /*
     * And a barrier the realm names a word for is not a barrier.
     *
     * 28 of Paradigm's exits and 27 of stock's are priced beyond any
     * character's reach — `Door [1000 picklocks/strength]` — and open to
     * anybody who says `use crowbar`, `sit throne`, `push button` or `ask
     * shadow guard morukai` while standing in front of them. The lever was
     * never on the exit's own requirement (`buildRealm` writes `actions` only
     * for an exit that *states* `Needs N Actions`, which a door never does),
     * so nothing reading the requirement could find it and `edgePenalty` —
     * which reads nothing else — called every one of them a wall.
     *
     * Asked only of an edge already priced as a wall, so the hot loop pays one
     * Map lookup on the 0.8% of exits that are walls rather than on all of
     * them; and priced exactly as `edgePenalty` prices a hidden exit whose
     * levers are all in reach, because it is the same rung — `Walker` pulls
     * both, one command per lever.
     *
     * Read off `priced` and never off the gate `openGates` holds open: a
     * pruned edge is impassable for a reason no lever touches — a class the
     * character is not, a listed pack lacking the lever's own item — and that
     * last one is a hidden exit, which certainly *does* have levers here.
     * `leverPrice` answering null leaves the wall exactly where it was.
     */
    const penalty =
      priced !== null && priced >= tuning().world.wallCost
        ? (this.leverPrice(from, exit.direction, exit.requirement?.actionsNeeded, traveller) ??
          walled)
        : walled;
    // Sizes first: these keys are strings built per edge, and the sets are nearly always empty.
    const refusedHere =
      (traveller.refused?.size ?? 0) > 0 && traveller.refused!.has(edgeKey(from, exit.direction));
    // A chance way is said until it lands, each try a step and a portal's surcharge, and a
    // passage is waited out (format 73). The fewest moves count both, the wait as moves walked.
    const tries = exit.requirement?.tries ?? 1;
    const waited = waitedMoves(exit.requirement);
    if (traveller.countsMoves === true)
      return refusedHere || penalty >= tuning().world.wallCost ? null : stepMoves(exit.requirement);

    // A portal costs its penalty over a plain step, so the router prefers
    // ordinary corridors unless the teleport genuinely shortens the way.
    const surcharge = invoked
      ? tuning().world.itemLandingCost
      : exit.direction === 'portal'
        ? tuning().world.portalPenalty
        : 0;
    const wall = refusedHere ? 100_000 : 0;
    // The whole step — the door's price and the portal's with it — is
    // discounted along a saved route: the player chose that door. A refusal is
    // not, because the server said no this session.
    const along =
      into !== null &&
      discount !== 1 &&
      traveller.preferred?.has(`${from}|${roomId(into.map, into.room)}`) === true
        ? discount
        : 1;
    // And what is waiting in the room being stepped into: a lair priced
    // against this character, or nothing where nothing can be weighed, or
    // where the walk is going to fight it anyway (`sought`).
    const weighed = into === null || pricing.sought?.at(entered) === true ? null : into;
    const death = weighed === null ? null : (pricing.runDeath?.at(entered, from) ?? null);
    // A lair's pass share only where no run was read: it is the dearer call.
    const { dangerCost, anotherWayPenalty } = routePrices(traveller.prices);
    const risk =
      weighed === null
        ? 0
        : roomRisk(
            weighed,
            death,
            () => pastUnseen(pricing.danger?.at(entered) ?? null, weighed, from, pricing.unseen),
            dangerCost
          );
    /*
     * And what the room itself does to whoever stands in it. Priced on the
     * same slope as a lair and for the same reason — the step from
     * *unpleasant* to *fatal* is continuous — but it is a **certainty** rather
     * than a fight that might be walked past, which is why it is added rather
     * than taken as the worse of the two: a poisoned lair is both.
     */
    const room =
      into === null || pricing.hazard === null
        ? 0
        : dangerPenalty(pricing.hazard.at(entered), tuning().world.wallCost, dangerCost);
    // And a step along the plan a different way is being asked for, priced
    // over rather than pruned (`another`). Never for a walk.
    const dearer =
      into !== null &&
      (traveller.penalised?.size ?? 0) > 0 &&
      traveller.penalised!.has(`${from}|${roomId(into.map, into.room)}`)
        ? anotherWayPenalty
        : 1;
    // And what passing takes, or the tries are expected to break, is fetched
    // again, at what spending an item's charge costs: the sceptre, the shovel.
    const breaks = exit.requirement?.breaks;
    const broken = breaks === undefined ? 0 : breaks.reduce((sum, item) => sum + item.chance, 0);
    const spent =
      ((exit.requirement?.takes?.length ?? 0) + broken * tries) * tuning().world.itemLandingCost;
    return (
      ((1 + surcharge) * tries + penalty + waited + spent + risk + room) * along * dearer + wall
    );
  }

  /**
   * One A* pass. `openGates` prices the three impassable conditions instead of
   * pruning them, which is how the failed case finds a path to explain itself.
   *
   * `drawsAhead` on the result is what makes asking twice affordable: a failed
   * search has already walked everything the character can reach, so it knows
   * whether a scatter door was among it. Without that, every unroutable pair
   * in the realm paid for the solve's sweeps to discover there had never been
   * a draw to take — measured at a p95 of 595ms against 121ms over 40 random
   * pairs, which is the whole of why this is reported rather than assumed.
   */
  private search(
    from: RoomId,
    to: RoomId,
    goal: WorldRoom,
    traveller: Traveller,
    openGates: boolean,
    useDraws: DrawAsk,
    useLandings = false,
    /** A cost past which no answer is wanted (`RouteOptions.within`). */
    ceiling = Infinity
  ): SearchResult {
    const pricing = this.pricing(traveller, openGates);
    const { discount, realm: flat } = pricing;
    const start = flat.numbers.get(from)!;
    const end = flat.numbers.get(to)!;
    /*
     * The least a way on from a room can cost: its fewest moves to the goal
     * with every gate open (`movesTo`), each at the cheapest a step can be.
     * That is one move, or the preferred fraction while any route is
     * preferred, since the step may be along one. It is never above the true
     * cost, so the first time the goal is popped its way is the cheapest, and
     * the search walks toward the goal where it once walked every room nearer
     * than it (2026-12-11). A room no way joins to the goal waits behind every
     * other.
     */
    const floor = traveller.countsMoves === true ? 1 : discount;
    const lower = this.goalMoves.to(flat, end);
    const heuristic = (room: number): number => {
      const moves = lower[room]!;
      return moves === -1 ? Infinity : moves * floor;
    };
    /*
     * What a draw is worth from here, where there is one to take. Solved once
     * per search rather than per expansion: it is a property of the goal and
     * the traveller, not of the room the door is in. Empty — which is every
     * route in the realm that never meets a scatter — costs the solve nothing,
     * because `scatterCosts` looks for doors before it sweeps for anything.
     */
    let solved: ReadonlyMap<number, number> | null = null;
    const draw = (spell: number): number | undefined => {
      if (!useDraws) return undefined;
      solved ??= this.scatterCosts(to, traveller, useDraws);
      return solved.get(spell);
    };

    // By room number (`flatRealm.ts`): the cheapest way found to each room, and the room and way it came by.
    const best = new Float64Array(flat.ids.length).fill(Infinity);
    const cameBy = new Array<{ prev: number; exit: Edge } | undefined>(flat.ids.length);
    const settled = new Uint8Array(flat.ids.length);
    const open = new CostHeap();
    let drawsAhead = false;
    let keysAhead = false;
    best[start] = 0;
    open.push(heuristic(start), start);

    /*
     * **An item that works wherever you stand is relaxed once, from where the
     * character is standing** — and that is optimal rather than a shortcut
     * taken for speed. Its landing is a fixed address, so using it at the
     * start costs the invocation and nothing else, and using it later costs
     * the invocation *plus* the walk to wherever you used it: the first
     * dominates every other room this search could expand it from.
     *
     * **Only the unbound ones reach here.** An item the realm gates on
     * `roomitem` works in one room and is a portal out of it
     * (`WorldGraph.linkItemLandings`), found by the ordinary search like any
     * other edge — which is the whole of the fix for *it is planning it from a
     * spot I am not in*. `WorldGraph.itemLandings()` withholds those, so this
     * cannot put the assumption back.
     *
     * The corollary is the reason `withinSteps` does not do this at all: the
     * hunting survey and the map ask *what is near*, and a room the whole
     * realm is one token away from is not a neighbour of anywhere. A bound
     * landing **is** counted there, correctly, because one move from `3/1`
     * really is one move.
     *
     * A `sys go` town is the same shape with nothing spent, so every search
     * takes it, priced as a portal: from Silvermere to the Barren Hills is
     * `sys go lost` and the walk on from the Lost City.
     */
    const fromHere = (exit: PortalExit, invoked: boolean): void => {
      const nextId = roomId(exit.map, exit.room);
      const next = flat.numbers.get(nextId);
      if (next === undefined || next === start) return;
      if (traveller.avoid?.has(nextId) === true) return;
      const price = this.stepCost(pricing, from, exit, next, invoked);
      if (price === null || price >= best[next]!) return;
      best[next] = price;
      cameBy[next] = { prev: start, exit };
      open.push(price + heuristic(next), next);
    };
    /*
     * **Of two ways of one cost into a room, the one from the room reached
     * more cheaply is kept, and of two such the lower-numbered**, and the
     * search goes on past the goal through every room that could still be on
     * a way of the same cost. Every room on a cheapest way is then walked on
     * from, whatever the heuristic said of it, so which of two equal ways is
     * answered is settled by the rooms and their costs alone. A portal added
     * at the far end of the realm changes the fewest moves from rooms it
     * never serves, and must not change which of two equal ways a route
     * takes. It is the way the search took while it walked rooms cheapest
     * first, before it had a direction (2026-12-11).
     */
    const equalWay = (next: number, prev: number, exit: Edge): void => {
      const by = cameBy[next];
      if (by === undefined) return;
      const sooner = best[prev]! - best[by.prev]!;
      if (sooner < 0 || (sooner === 0 && prev < by.prev)) cameBy[next] = { prev, exit };
    };
    let arrived = false;
    for (const exit of this.sysGoWays.of(traveller.sysGo)) fromHere(exit, false);
    if (useLandings) for (const exit of this.index.itemLandings()) fromHere(exit, true);

    // Once arrived, only rooms that may be on a way of the same cost are left to walk.
    while (open.size > 0 && !(arrived && open.least > best[end]!)) {
      this.spend();
      const current = open.pop();
      // A room is walked on from once, at its cheapest: a dearer copy of it
      // still on the heap is passed over.
      if (settled[current] === 1) continue;
      settled[current] = 1;
      if (current === end) {
        arrived = true;
        continue;
      }

      const currentId = flat.ids[current]!;
      const currentCost = best[current]!;
      // The heap pops in order, so the first room past the ceiling means every
      // way left is past it too.
      if (currentCost + heuristic(current) > ceiling) break;

      // The room's exits, and any scripted teleports the router may walk —
      // one relaxation, because a portal is priced like any other gated edge.
      const ways = flat.ways[current]!;
      const leads = flat.leads[current]!;
      for (let way = 0; way < ways.length; way += 1) {
        const exit = ways[way]!;
        // A way with no requirement demands nothing, and most have none.
        if (!keysAhead && exit.requirement !== null && exit.requirement !== undefined) {
          const items = itemsDemanded(
            standingRequirement(exit.requirement ?? null, currentId, exit.direction, traveller)
          );
          keysAhead = items.some((item) => traveller.keys?.includes(item) !== true);
        }
        /*
         * A draw is not an edge, so it is never relaxed as one: relaxing it
         * would put the exit table's room on the plan and every step after it
         * would be directions from somewhere the character is not. What it
         * *is* is a move to the destination with a price — the moves expected
         * between stepping through and standing there, which is what
         * `scatterCosts` solves — so the goal itself is what it relaxes, and
         * the step through it is the last one the plan can hold.
         */
        if (exit.requirement?.spellEffect === 'scatters') {
          const landing = exit.requirement.landing;
          if (landing !== undefined) drawsAhead = true;
          const expected = landing === undefined ? undefined : draw(landing.spell);
          if (expected === undefined) continue;
          const price = this.stepCost(pricing, currentId, exit, -1);
          if (price === null) continue;
          const tentative = currentCost + price + expected;
          if (tentative === best[end]) equalWay(end, current, exit);
          if (tentative >= best[end]!) continue;
          best[end] = tentative;
          cameBy[end] = { prev: current, exit };
          open.push(tentative, end);
          continue;
        }

        const next = leads[way]!;
        // An exit pointing outside the dataset is a hole in the data, not a
        // route; following it would produce a step that cannot be walked.
        if (next === -1) continue;
        // The one pruning this router does on the traveller's account, and
        // only while it is answering *is there another way*. See `avoid`.
        if (traveller.avoid !== undefined && traveller.avoid.has(flat.ids[next]!)) continue;
        if (traveller.avoidEdges?.has(`${currentId}|${exit.direction}`) === true) continue;

        const price = this.stepCost(pricing, currentId, exit, next);
        if (price === null) continue;
        const tentative = currentCost + price;
        if (tentative === best[next]) equalWay(next, current, exit);
        if (tentative >= best[next]!) continue;

        best[next] = tentative;
        cameBy[next] = { prev: current, exit };
        open.push(tentative + heuristic(next), next);
      }

      // And the ways walked one fixed way from here, each one edge to its last room.
      for (const edge of this.pins().from.get(currentId) ?? []) {
        const next = flat.numbers.get(edge.to);
        if (next === undefined) continue;
        const price = this.pinnedCost(pricing, edge);
        if (price === null) continue;
        const tentative = currentCost + price;
        if (tentative === best[next]) equalWay(next, current, edge);
        if (tentative >= best[next]!) continue;
        best[next] = tentative;
        cameBy[next] = { prev: current, exit: edge };
        open.push(tentative + heuristic(next), next);
      }
    }
    if (arrived) {
      // A pass that arrived asks nothing further: `landingsAhead` is read only
      // on the failure path, and computing it here would price eight lookups
      // onto every successful route in the realm.
      const cameFrom = new Map<RoomId, { prev: RoomId; exit: Edge }>();
      for (let at = end, by = cameBy[at]; by !== undefined; at = by.prev, by = cameBy[at])
        cameFrom.set(flat.ids[at]!, { prev: flat.ids[by.prev]!, exit: by.exit });
      return {
        found: { cameFrom, cost: best[end]! },
        drawsAhead,
        doorsBelow: useDraws ? [] : this.doorsBelow(best, best[end]!, heuristic),
        landingsAhead: false,
        keysAhead
      };
    }
    return {
      found: null,
      drawsAhead,
      doorsBelow: [],
      landingsAhead: this.index.itemLandings().some((exit) => {
        const landed = flat.numbers.get(roomId(exit.map, exit.room));
        return landed === undefined || best[landed] === Infinity;
      }),
      keysAhead
    };
  }

  /**
   * The item this edge uses, by name, where the wire said the pack's copy has
   * no uses left (`Traveller.usedUp`); null for any other edge. Read off what
   * the edge spends, so a gate that only asks for an item carried is not one.
   * `withinSteps` does not ask this: the only items kept at none are used
   * from anywhere, and those edges are not in the graph it sweeps.
   */
  private usesSpent(exit: WorldExit | PortalExit, traveller: Traveller): string | null {
    // The size first: the list is nearly always empty, and this is asked per edge.
    if ((traveller.usedUp?.length ?? 0) === 0) return null;
    const spends = this.spends.get(exit as PortalExit);
    return spends !== undefined && traveller.usedUp!.includes(spends.id) ? spends.name : null;
  }

  /** Every gate on a found path this traveller cannot pass, in walking order. */
  private blocksAlong(
    cameFrom: Map<RoomId, { prev: RoomId; exit: Edge }>,
    to: RoomId,
    traveller: Traveller
  ): RouteBlock[] {
    const blocks: RouteBlock[] = [];
    for (const { prev, at: cursor, exit } of linksOf(cameFrom, to).reverse()) {
      const spent = this.usesSpent(exit, traveller);
      if (spent !== null) blocks.unshift({ kind: 'usedUp', at: prev, to: cursor, name: spent });
      const standing = standingRequirement(exit.requirement, prev, exit.direction, traveller);
      const blocked = edgeBlock(standing, traveller);
      if (blocked) {
        const name = this.rooms.get(cursor)?.name ?? cursor;
        const requirement = blocked.requirement;
        if (blocked.kind === 'key' || blocked.kind === 'item') {
          /*
           * Both name a thing the pack does not hold, so both look it up here
           * — this is where the realm's item table is, and `describeBlock` is
           * in `src/shared` where it is not. `Key: 1124` on a route panel is
           * the exact half-read `describeObstacle`'s own header refuses for the
           * chip beside it.
           */
          const wanted = blocked.itemId ?? requirement.keyId;
          const item = wanted === undefined ? undefined : this.index.item(wanted);
          blocks.unshift({
            kind: blocked.kind === 'key' ? 'key' : 'carry',
            at: prev,
            to: cursor,
            name,
            ...(wanted === undefined
              ? {}
              : blocked.kind === 'key'
                ? { keyId: wanted }
                : { itemId: wanted }),
            ...(item === undefined ? {} : { itemName: item.name })
          });
        } else if (blocked.kind === 'level') {
          // An item's own level gate names the item, not the room it lands
          // in: *token of Silvermere needs level 25* is the sentence, and
          // *Pier needs level 25* is a claim about the wrong thing.
          const gate = requirement.usableBy?.minLevel;
          // A room script's portal states its level as a gate, an exit's as its instruction.
          const bounds = levelGateOf(requirement);
          const member = gate === undefined ? memberShutOut(bounds, traveller) : null;
          blocks.unshift({
            kind: 'level',
            at: prev,
            to: cursor,
            name: gate === undefined ? name : (this.spends.get(exit as PortalExit)?.name ?? name),
            level: traveller.level ?? null,
            ...(gate !== undefined
              ? { minLevel: gate }
              : bounds?.min === undefined
                ? {}
                : { minLevel: bounds.min }),
            ...(bounds?.max === undefined ? {} : { maxLevel: bounds.max }),
            ...(member === null ? {} : { member })
          });
        } else if (blocked.kind === 'toll') {
          /*
           * The price and the purse, so the sentence can state the shortfall
           * rather than assert the character has nothing. Both omitted when
           * genuinely unknown — a gate the realm priced at nothing recorded, and
           * a purse no listing has stated — because absent and zero are
           * different answers and this sentence is read to decide what to do.
           */
          blocks.unshift({
            kind: 'toll',
            at: prev,
            to: cursor,
            name,
            ...(requirement.tollCopper === undefined ? {} : { tollCopper: requirement.tollCopper }),
            ...(traveller.wealth === null || traveller.wealth === undefined
              ? {}
              : { purseCopper: traveller.wealth }),
            ...(traveller.fareCeiling === null || traveller.fareCeiling === undefined
              ? {}
              : { ceilingCopper: traveller.fareCeiling })
          });
        } else if (blocked.kind === 'ability') {
          /*
           * The counter, the window and what the character holds.
           *
           * `held` is never a guess: this block exists only where the ability
           * gate failed (`abilityHeld`), which it does only against a listing,
           * so an id the listing did not name is zero because a complete
           * listing enumerates.
           *
           * Named as the list's own server names it (`listedAbilityName`). An
           * id the enum does not hold leaves the name off and the number stands.
           */
          const gate = (requirement.abilities ?? [])[0];
          const id = gate?.id ?? requirement.abilityId;
          if (id !== undefined) {
            const named = listedAbilityName(id, traveller.counters);
            blocks.unshift({
              kind: 'quest',
              at: prev,
              to: cursor,
              name,
              abilityId: id,
              ...(named === null ? {} : { counterName: named }),
              held: traveller.counters?.sums[id] ?? 0,
              ...(gate?.atLeast === undefined ? {} : { atLeast: gate.atLeast }),
              ...(gate?.atMost === undefined ? {} : { atMost: gate.atMost })
            });
          }
        } else {
          /*
           * The three the character *is*, in one block shape: which condition,
           * what it carries, and whichever half of the gate the realm stated.
           * An alignment window arrives written — `Saint to Seedy` — because
           * it is one fact with two ends, and the sentence should not have to
           * put them back together.
           */
          /*
           * **Named, not numbered.** `admits only class 6` is the `Key: 1124`
           * half-read again, and the table that fixes it is on the index —
           * `WorldGraph.namedClasses` and `namedRaces` exist for exactly this,
           * and their own doc says so: *a bare list of numbers is the half-read
           * `WorldLookup` already carries `classNames` to avoid*. A row id the
           * realm's table does not hold falls back to the number, which is
           * still more than nothing and is honest about being a number.
           */
          const table =
            blocked.kind === 'class'
              ? this.index.namedClasses()
              : blocked.kind === 'race'
                ? this.index.namedRaces()
                : {};
          const named = (id: number | null | undefined): string | number | null =>
            id === null || id === undefined ? null : (table[id] ?? id);
          const mine =
            blocked.kind === 'alignment'
              ? (traveller.alignment ?? null)
              : named(blocked.kind === 'class' ? traveller.classId : traveller.raceId);
          // An item's allow-list is several names where an exit's gate is
          // one, and the item is what admits them, not the room it lands in.
          const allowed =
            blocked.kind === 'class'
              ? requirement.usableBy?.classes
              : blocked.kind === 'race'
                ? requirement.usableBy?.races
                : undefined;
          const admits =
            blocked.kind === 'alignment'
              ? requirement.minAlignment === undefined
                ? evilWindow(requirement)
                : `${requirement.minAlignment} to ${requirement.maxAlignment ?? requirement.minAlignment}`
              : allowed !== undefined
                ? allowed.map((id) => String(named(id))).join(', ')
                : (named(blocked.kind === 'class' ? requirement.classOk : requirement.raceOk) ??
                  undefined);
          const refuses =
            named(blocked.kind === 'class' ? requirement.classNo : requirement.raceNo) ?? undefined;
          blocks.unshift({
            kind: 'born',
            at: prev,
            to: cursor,
            name,
            condition: blocked.kind,
            mine,
            ...(admits === undefined ? {} : { admits }),
            ...(refuses === undefined ? {} : { refuses })
          });
        }
      } else {
        // Not pruned, but priced as a wall: a door below both skills, which
        // the plan itself walks when nothing else leads there.
        const wall = edgeWall(standing, traveller);
        // Named as a wall only where nothing here opens it, the reading
        // `stepCost` priced it by. `Levers.pullLevers` sends the phrase.
        if (
          wall !== null &&
          this.leverPrice(prev, exit.direction, exit.requirement?.actionsNeeded, traveller) === null
        ) {
          const item = wall.keyId === undefined ? undefined : this.index.item(wall.keyId);
          const off = switchedOff(wall, traveller);
          blocks.unshift({
            kind: 'door',
            at: prev,
            to: cursor,
            name: this.rooms.get(cursor)?.name ?? cursor,
            ...(wall.pickDifficulty === undefined ? {} : { pickDifficulty: wall.pickDifficulty }),
            ...(wall.bashDifficulty === undefined ? {} : { bashDifficulty: wall.bashDifficulty }),
            picklocks: traveller.own ? traveller.own.picklocks : (traveller.pickSkill ?? null),
            strength: traveller.own ? traveller.own.strength : (traveller.strength ?? null),
            ...(off.length === 0 ? {} : { switchedOff: off }),
            ...(wall.keyId === undefined ? {} : { keyId: wall.keyId }),
            ...(item === undefined ? {} : { itemName: item.name }),
            ...this.leverSaying(prev, exit.direction, exit.requirement?.actionsNeeded)
          });
        }
        // And a hidden exit walled by a barrier switch the player turned off.
        const barrier = barrierSwitchedOff(standing, traveller);
        if (barrier !== null) {
          const name = this.rooms.get(cursor)?.name ?? cursor;
          blocks.unshift({ kind: 'switchedOff', at: prev, to: cursor, name, barrier });
        }
        // And a fall walled because the bar is unread: the route changes once it is.
        const hit = hitUnread(exit.requirement ?? null, traveller);
        if (hit !== null) {
          blocks.unshift({
            kind: 'hit',
            at: prev,
            to: cursor,
            name: this.rooms.get(cursor)?.name ?? cursor,
            command: wayCommand(exit),
            spellName: hit.name,
            most: hit.most
          });
        }
      }
    }
    return blocks;
  }

  private buildRoute(
    cameFrom: Map<RoomId, { prev: RoomId; exit: Edge }>,
    to: RoomId,
    cost: number,
    traveller: Traveller,
    useDraws: DrawAsk = false
  ): Route {
    const steps: RouteStep[] = [];
    for (const { prev, at: cursor, exit } of linksOf(cameFrom, to).reverse()) {
      const destination = this.rooms.get(cursor);
      /*
       * **Nothing about the room, where the room is a draw.**
       *
       * `cursor` on a scatter step is the *destination of the journey*, which
       * is the node the search relaxed — so every fact taken off it here would
       * describe a room the character is not walking into. `stepCost` already
       * says so in the price: it passes `into: null` and charges nothing for
       * what waits there, because nobody knows. Carrying the figures anyway
       * made the price and the step disagree about one move, and three readers
       * acted on the step: `AutoLight` was handed the goal's darkness for a
       * room it was not entering, `holdForTrap` reserved health against the
       * old man's own lair before a step that does not reach it, and
       * `lairsAlong().deadly` named a room the step never enters — which
       * `otherWay` then prunes on.
       */
      const drawn = this.scatterOn(exit, to, traveller, useDraws);
      const arriving = drawn.scatter === undefined ? destination : undefined;
      // The figure the step was priced by, so the panel can say what waits
      // there rather than only what the walk costs in total.
      const pass =
        arriving === undefined || traveller.danger === undefined
          ? null
          : traveller.danger(arriving);
      const hazard =
        arriving === undefined || traveller.hazard === undefined
          ? null
          : traveller.hazard(arriving);
      const lairDamage =
        arriving === undefined || traveller.lairDamage === undefined
          ? null
          : traveller.lairDamage(arriving);
      const runDeath =
        arriving === undefined || traveller.runDeath === undefined
          ? null
          : traveller.runDeath(arriving, prev);
      // Less the sneak only where the pass is what the step was priced by (`roomRisk`).
      const danger =
        arriving === undefined || runDeath !== null
          ? pass
          : pastUnseen(pass, arriving, prev, traveller.unseen);
      steps.unshift({
        from: prev,
        to: cursor,
        direction: exit.direction,
        command: wayCommand(exit),
        name: destination?.name ?? '',
        requirement: exit.requirement,
        /*
         * The same sentences the map draws, on the step. `requirement.kind`
         * alone put `toll` beside a room name with the price it charges sitting
         * unread in the same object — the exact asymmetry `RouteBlock` already
         * records for a route that was refused outright.
         */
        ...(exit.requirement
          ? {
              obstacle: describeObstacle(
                exit.requirement,
                this.index,
                // A door's lever is not on the door: the step is what knows
                // where it is standing, so the join is made here.
                leverOpening(this.index, prev, exit.direction)
              )
            }
          : {}),
        // Absent is not dark: `buildRealm` writes a level only when the realm
        // recorded a non-zero one.
        dark: arriving?.light !== undefined && arriving.light < 0,
        // And the level itself, for the light arithmetic: how dark decides
        // whether a torch is worth lighting, and `dark` alone cannot say.
        ...(arriving?.light !== undefined && arriving.light < 0 ? { light: arriving.light } : {}),
        ...(arriving?.lair !== undefined ? { lair: true as const } : {}),
        // A lair a sneak always gets past costs nothing, which is weighed and not unknown.
        ...(danger !== null && (danger > 0 || arriving?.lair !== undefined) ? { danger } : {}),
        ...(lairDamage !== null && lairDamage > 0 ? { lairDamage } : {}),
        ...(runDeath !== null ? { runDeath } : {}),
        // And what the room itself does to whoever stands in it, by the same
        // rule and from the same call the router priced the step with.
        ...(hazard !== null && hazard > 0 ? { hazard } : {}),
        // And the word, where the share is a discouragement and not a figure.
        ...(hazard !== null && hazard > 0 && arriving !== undefined
          ? this.hazardWord(arriving, traveller)
          : {}),
        /*
         * **Either of them reaching the wall makes the step deadly.** It was
         * the lair's flag alone, so a room whose own *spell* takes the whole
         * bar — `magma heat` is 30–60 against a level-4 character — priced as
         * a wall, was walked, and said nothing at the head of the plan. The
         * two facts are different and what they mean for the reader is the
         * same one: you are expected to die there.
         */
        ...(stepIsDeadly(
          runDeath,
          danger,
          hazard,
          arriving !== undefined && runBesidePass(arriving)
        ) || hitKnownToKill(exit.requirement ?? null, traveller)
          ? { deadly: true }
          : {}),
        /*
         * And a lair the router could not weigh (an unread bar, a monster the
         * arithmetic cannot price), which is not a lair that costs nothing:
         * the route cards say so rather than *no lairs* (todo 806).
         */
        ...(arriving?.lair !== undefined &&
        traveller.danger !== undefined &&
        danger === null &&
        runDeath === null
          ? { lairUnweighed: true }
          : {}),
        // And a room of wanderers whose fights have not run, likewise (todo 25).
        ...(arriving?.wanderers !== undefined &&
        traveller.runDeath !== undefined &&
        runDeath === null
          ? { wanderersUnweighed: true }
          : {}),
        /*
         * And what the step spends, where the step is an item being used
         * rather than a move being made. Keyed on the exit object, which is
         * shared and never rebuilt, so this is a lookup and not a second
         * reading of the item table.
         */
        ...(this.spends.has(exit as PortalExit)
          ? {
              invoke: {
                ...this.spends.get(exit as PortalExit)!,
                // Where it is used, which is the room the step leaves from —
                // the one fact a teleport's row cannot get from its position
                // in the list.
                at: { room: prev, name: this.rooms.get(prev)?.name ?? '' }
              }
            }
          : {}),
        /*
         * And the one step after which the plan stops being a plan. `to` above
         * is already the destination rather than the room this move reaches,
         * because that is the node the search relaxed — see `RouteStep.scatter`
         * — so this is what says the arrival is a draw and what it is expected
         * to cost from here.
         */
        ...drawn
      });
    }

    const hazards = this.hazardsAlong(steps, traveller);
    return { steps, cost, blocked: false, ...(hazards.length > 0 ? { hazards } : {}) };
  }

  /**
   * The room spells a route walks through, folded one entry per spell.
   *
   * Per spell rather than per room because that is the shape of the answer: a
   * route down the Silver River crosses eight hundred rooms of one spell, and
   * a list of eight hundred lines saying *river damage* is a list nobody
   * reads. What the reader wants is the name, how many rooms, what each costs
   * — and above all what would stop it, which is one fact for all of them.
   *
   * `needs` is filtered against the pack, so an item already carried is not
   * offered as a thing to fetch. It is filtered nowhere else: a character
   * whose pack nobody has listed is told what the realm says, which is the
   * honest half-answer rather than silence.
   */
  private hazardsAlong(steps: readonly RouteStep[], traveller: Traveller): RouteHazard[] {
    const folded = new Map<number, RouteHazard>();
    // A draw's `to` is the destination, not the room the step reaches: its
    // landing rooms are read instead, with no share of health priced for them.
    const entered = steps.flatMap((step) => {
      const drawn = step.scatter !== undefined;
      const rooms = roomsEntered([step], (id) => this.rooms.get(id)?.spell);
      return rooms.map((id) => ({ id, name: step.name, drawn, step }));
    });
    for (const { id, name, drawn, step } of entered) {
      const room = this.rooms.get(id);
      if (room?.spell === undefined) continue;
      const spell = this.index.spellById(room.spell);
      const stated = this.index.hazardOf(room, traveller, traveller.ward);
      if (spell === null || stated === null) continue;
      const up = this.wardsUp(stated, traveller);
      if (hazardAvoided(stated, traveller.keys, up)) continue;
      // What is left of it for this pack, and what would take more of it off.
      const hazard = hazardCarried(stated, traveller.keys, up);
      const seen = folded.get(spell.id);
      if (seen !== undefined) {
        seen.rooms += 1;
        continue;
      }
      folded.set(spell.id, {
        id: spell.id,
        spell: spell.name,
        rooms: 1,
        first: { room: id, name: drawn ? room.name : name },
        /*
         * The first room's share stands for all of them, and that is exact
         * rather than a sample: the damage is a figure the realm states per
         * *spell*, and the health it is a share of is the health the route was
         * planned at — so every room casting this spell is priced identically.
         * Null where nothing could be weighed, which is not zero: the count
         * and what stops it are still worth saying.
         */
        share: drawn ? null : (step.hazard ?? null),
        ...(hazard.damage === undefined ? {} : { damage: hazard.damage }),
        unread: hazard.unread === true,
        summons: hazard.summons === true,
        relocates: hazard.relocates === true,
        needs: hazardStoppers(hazard, 'fails').flatMap((id) => {
          if (traveller.keys?.includes(id) === true) return [];
          const item = this.index.item(id);
          // A row the item index cannot name is left out: `carry item 3609`
          // is the exact half-read `describeObstacle` refuses for a key.
          return item === undefined ? [] : [{ id, name: item.name }];
        }),
        needsSpell: hazardStoppers(hazard, 'wards').flatMap((id) => {
          const named = this.index.spellById(id);
          return named === null ? [] : [named.name];
        }),
        ...(this.wardHeld(hazard, traveller) ? { wardHeld: true as const } : {})
      });
    }
    const rooms = entered.map(({ id }) => id);
    const spellOf = (id: RoomId): number | undefined => this.rooms.get(id)?.spell;
    const { fullHealth } = traveller;
    const brief = (hazard: RouteHazard): boolean =>
      crossedBriefly(
        { id: hazard.id, hazard },
        rooms,
        rooms.slice(-1),
        spellOf,
        fullHealth === undefined ? traveller.shareOfHealth : healthShare(fullHealth)
      );
    // Worst first: the reader is deciding whether to walk it, and the figure
    // that decides is the heaviest one.
    const hazards = [...folded.values()]
      .map((hazard) => (brief(hazard) ? { ...hazard, needs: [], brief: true as const } : hazard))
      .sort((a, b) => (b.share ?? 0) * b.rooms - (a.share ?? 0) * a.rooms || b.rooms - a.rooms);
    /*
     * And the passages the way in puts the character under (todo 104), said
     * as the plan says them: the chip reads *run through* off `corridor`,
     * or names what must be worn where the walk outlasts the spell.
     */
    const passages = passageHazards(
      steps,
      (room) => this.index.spellOver(room),
      traveller.keys,
      (corridor) =>
        wearableStoppers(corridor, (id) => this.index.item(id), this.index.wearer(traveller))
    );
    return [...hazards, ...passages];
  }

  /**
   * This traveller, with one more thing in the pack.
   *
   * `carrying` above prices every room with all that would take more of its
   * spell off, because it is asking what that would buy. This is the narrower
   * question — the character is about to hold *this* row and nothing else new —
   * so the item joins `keys`, which opens the doors it is a key to, and the
   * hazards it stops go quiet through the same `hazardAvoided` join the router
   * uses everywhere, and what it stops of one effect comes off the price
   * through `hazardCarried`. Nothing else about the traveller moves.
   */
  holding(traveller: Traveller, item: number): Traveller {
    const keys = packWith(undefined, traveller.keys, [item]);
    const priced = traveller.hazard;
    if (priced === undefined) return { ...traveller, keys };
    return {
      ...traveller,
      keys,
      hazard: (room, carrying = keys) => {
        const hazard = this.index.hazardOf(room, traveller, traveller.ward);
        return hazard !== null && hazardAvoided(hazard, carrying) ? null : priced(room, carrying);
      }
    };
  }

  /**
   * The word that opens this step here, for the head of the plan.
   *
   * Asked of the lever index and **not** of `leverPrice`, because this
   * is only reached when the price already said *wall* — and the most useful
   * case of that is a lever whose item the listed pack lacks. *Say "use crowbar"
   * here, carrying crowbar* is the errand; *needs 1000 picklocks, your
   * picklocks are not known yet* is the same door with the answer left out.
   */
  private leverSaying(
    from: RoomId,
    direction: string,
    actionsNeeded: number | undefined
  ): { opensBySaying?: string; opensItemName?: string } {
    // Read by `leverRooms`, as the price reads it: a lever here among others elsewhere.
    const { rooms, everyRoom } = leverRooms(this.index.leversFor(from, direction), actionsNeeded);
    const lever = everyRoom ? undefined : rooms.get(from)?.[0];
    if (lever === undefined) return {};
    const item = lever.item === undefined ? undefined : this.index.item(lever.item);
    return {
      opensBySaying: lever.say,
      ...(item === undefined ? {} : { opensItemName: item.name })
    };
  }

  /**
   * What a barrier costs when the realm names a word that opens it *here*, or
   * null when nothing here does.
   *
   * One function rather than a price and a predicate beside it, because the
   * price and the plan have to agree about what a wall is: split in two, a
   * door the listed pack could not open after all was charged the wall by one
   * and reported as no wall by the other.
   *
   * `openableHere`'s question asked of a step rather than of a requirement,
   * because a door's levers are never on its requirement: `buildRealm` writes
   * `Requirement.actions` only for an exit that states `Needs N Actions`, and
   * a `Door` states nothing of the kind. So the only place the two ends are
   * joined is the lever index, and this is the one reading of it — shared by
   * the price (`stepCost`), the plan (`blocksAlong`) and the search for
   * another way (`otherWay`), for the reason `openableHere` already gives:
   * three copies of *can this be opened from here* agree exactly until one is
   * edited.
   *
   * The levers the walk pulls, and the same price `edgePenalty` puts on a
   * hidden exit in that shape, because `Walker` sends both the same way: one
   * command per lever, then the step again. Levers somewhere else add the walk
   * to them and back (`leverDetour`, todo 837), which `Levers.fetchLever`
   * makes when the server refuses the step.
   */
  private leverPrice(
    from: RoomId,
    direction: string,
    actionsNeeded: number | undefined,
    traveller: Traveller
  ): number | null {
    // Auto-Pull Levers off: no lever opens it for this traveller.
    if (!(traveller.forcing ?? FORCING_ALL).levers) return null;
    const walk = this.leverDetour(from, direction, actionsNeeded, traveller);
    if (walk === null) return null;
    /*
     * And the pack decides, exactly as it does for a hidden exit's levers
     * (`actionItemLacking`): `use crowbar` opens the warehouse door at 1/1104
     * and the server answers *You don't have crowbar to use!* without one. A
     * listed pack lacking it is the wall again — null, so every reader agrees
     * this step is one — while a pack nobody has listed is *nobody has looked*
     * and pays the unevaluated price on top. Todo 13 in a second spelling: a
     * route was planned through *hold up talisman* at the cost of a free
     * lever, by a character with no talisman.
     */
    const open = 25 + 5 * walk.pulled.length + walk.detour;
    const wanted = walk.pulled
      .map((lever) => lever.item)
      .filter((item): item is number => item !== undefined);
    const held = wanted.map((item) => packHolds(traveller, item));
    if (held.every((answer) => answer === 'held')) return open;
    return held.includes('absent') ? null : open + UNEVALUATED;
  }

  /**
   * The levers a walk to this door's levers pulls and what the walk costs
   * there and back, or null where none opens it for this traveller (todo 837).
   *
   * Read the way `Levers.fetchLever` walks it (`leverRooms`): a counted set is
   * a round of its rooms in the realm's order and back; otherwise the room
   * the step leaves from if a lever is there, else the one cheapest there and
   * back. Each leg is measured with `sweepTo`, and a walk past
   * `tuning.world.leverDetourCost`, into a room the traveller avoids, or with
   * no way there or back, is null. The Grand Stair door at 7/150 opens only
   * from 7/152, and priced as a wall it kept Black House from the Fungus
   * Forest. Priced once per door per traveller (`leverDetours`), and a sweep
   * pricing a walk prices no lever walk of its own, so the walk it finds is
   * one a character can make without another lever.
   */
  private leverDetour(
    from: RoomId,
    direction: string,
    actionsNeeded: number | undefined,
    traveller: Traveller
  ): LeverWalk | null {
    const levers = this.index.leversFor(from, direction);
    if (levers.length === 0) return null;
    const { rooms, everyRoom } = leverRooms(levers, actionsNeeded);
    const here = rooms.get(from);
    if (!everyRoom && here !== undefined) return { pulled: here, detour: 0 };
    if (this.pricingLever) return null;
    const key = edgeKey(from, direction);
    const known = this.leverDetours.get(traveller) ?? new Map<string, LeverWalk | null>();
    this.leverDetours.set(traveller, known);
    if (known.has(key)) return known.get(key) ?? null;
    this.pricingLever = true;
    let walk: LeverWalk | null;
    try {
      walk = everyRoom
        ? this.leverRound(from, [...rooms.keys()], levers, traveller)
        : this.nearestLever(from, rooms, traveller);
    } finally {
      this.pricingLever = false;
    }
    if (walk !== null && walk.detour > tuning().world.leverDetourCost) walk = null;
    known.set(key, walk);
    return walk;
  }

  /** A counted set's rooms walked in order from `from` and back to it, or null. */
  private leverRound(
    from: RoomId,
    rooms: readonly RoomId[],
    levers: readonly RemoteLever[],
    traveller: Traveller
  ): LeverWalk | null {
    // A lever in a room this traveller keeps out of is not pulled.
    if (rooms.some((room) => traveller.avoid?.has(room) === true)) return null;
    let detour = 0;
    const stops = [from, ...rooms, from];
    for (let leg = 1; leg < stops.length; leg += 1) {
      const cost = this.legCost(stops[leg - 1]!, stops[leg]!, traveller);
      if (cost === null) return null;
      detour += cost;
    }
    return { pulled: levers, detour };
  }

  /** Of alternative lever rooms, the one cheapest there and back, or null. */
  private nearestLever(
    from: RoomId,
    rooms: ReadonlyMap<RoomId, readonly RemoteLever[]>,
    traveller: Traveller
  ): LeverWalk | null {
    const open = new Set([...rooms.keys()].filter((room) => traveller.avoid?.has(room) !== true));
    let best: LeverWalk | null = null;
    for (const [room, there] of this.sweepTo(from, open, traveller)) {
      const back = this.legCost(room, from, traveller);
      if (back === null) continue;
      const detour = there.cost + back;
      if (best === null || detour < best.detour) best = { pulled: rooms.get(room)!, detour };
    }
    return best;
  }

  /** The router's cost of the cheapest walk from `start` to `end`, or null. */
  private legCost(start: RoomId, end: RoomId, traveller: Traveller): number | null {
    if (start === end) return 0;
    return this.sweepTo(start, new Set([end]), traveller).get(end)?.cost ?? null;
  }

  /**
   * Every move from a room with every gate open: the exits and portals as
   * `search` follows them, a draw as each room its range holds. What
   * `RealmJoins` reads the realm by.
   */
  private movesFrom(id: RoomId): Array<{ exit: WorldExit | PortalExit; to: RoomId }> {
    const room = this.rooms.get(id);
    if (room === undefined) return [];
    const draws = this.scatterDoors();
    return [...room.exits, ...this.portalsFrom(id)].flatMap((exit) => {
      const landing = exit.requirement?.landing;
      if (exit.requirement?.spellEffect !== 'scatters') return [{ exit, to: this.beyond(exit) }];
      const rooms = landing === undefined ? [] : (draws.get(landing.spell)?.rooms ?? []);
      return rooms.map((to) => ({ exit, to }));
    });
  }

  /** Whether the realm joins the two rooms, from where the character stands or a `sys go` town. */
  private joined(from: RoomId, to: RoomId, traveller: Traveller): boolean {
    const joins = this.joins();
    return (
      joins.joined(from, to) ||
      this.sysGoWays
        .of(traveller.sysGo)
        .some((exit) => joins.joined(roomId(exit.map, exit.room), to))
    );
  }

  /** The rooms an item used anywhere puts the character in. */
  private landedRooms(): RoomId[] {
    return this.index.itemLandings().map((exit) => roomId(exit.map, exit.room));
  }

  /**
   * The realm's moves with every gate open (`RealmJoins`, over `movesFrom`)
   * and the item landings. A superset of every search, so a no is final.
   */
  private joins(): RealmJoins {
    if (this.realmJoins !== null) return this.realmJoins;
    this.realmJoins = new RealmJoins({
      rooms: () => this.rooms.keys(),
      next: (id) => this.movesFrom(id).map(({ to }) => to),
      landings: () => this.landedRooms()
    });
    return this.realmJoins;
  }

  /**
   * Everything the landings can reach between them, requirements ignored.
   *
   * One multi-source sweep rather than one per item, because the question is
   * *could any of them help* and the union answers it. Gates are ignored so
   * the answer stays a superset of what any traveller could do with them: it
   * may say yes where the real answer is no, which costs one search, and it
   * must never say no where the real answer is yes, which would lose a route.
   */
  private landingsReach(): ReadonlySet<RoomId> {
    if (this.landingReachable !== null) return this.landingReachable;
    const seen = new Set<RoomId>();
    let frontier: RoomId[] = [];
    for (const exit of this.index.itemLandings()) {
      const id = roomId(exit.map, exit.room);
      if (this.rooms.has(id) && !seen.has(id)) {
        seen.add(id);
        frontier.push(id);
      }
    }
    while (frontier.length > 0) {
      const next: RoomId[] = [];
      for (const id of frontier) {
        const room = this.rooms.get(id);
        if (room === undefined) continue;
        for (const exit of room.exits) {
          if (exit.requirement?.spellEffect === 'scatters') continue;
          const to = this.beyond(exit);
          if (!seen.has(to) && this.rooms.has(to)) {
            seen.add(to);
            next.push(to);
          }
        }
        for (const portal of this.portalsFrom(id)) {
          const to = roomId(portal.map, portal.room);
          if (!seen.has(to) && this.rooms.has(to)) {
            seen.add(to);
            next.push(to);
          }
        }
      }
      frontier = next;
    }
    this.landingReachable = seen;
    return seen;
  }
}

/**
 * Which half of an item's use gate this traveller fails, or null — through
 * `equipBlock`, the one rule for who may use a thing, so the card that greys
 * a token out and the router that refuses to plan it cannot disagree. The
 * names tables are the card's concern; a block here is named by
 * `blocksAlong`.
 */
function useGateShut(
  requirement: Requirement,
  traveller: Traveller
): 'class' | 'race' | 'level' | null {
  if (requirement.usableBy === undefined) return null;
  const wearer: Wearer = {
    ...UNKNOWN_WEARER,
    classId: traveller.classId ?? null,
    raceId: traveller.raceId ?? null,
    level: traveller.level ?? null
  };
  const shut = equipBlock(requirement.usableBy, wearer);
  // A use gate names classes, races and a level; the rest are kit's.
  return shut?.kind === 'class' || shut?.kind === 'race' || shut?.kind === 'level'
    ? shut.kind
    : null;
}

/** A block's identity across two explanations of one refusal: the edge. */
function blockKey(block: RouteBlock): string {
  return 'at' in block && 'to' in block ? `${block.kind}|${block.at}|${block.to}` : block.kind;
}
