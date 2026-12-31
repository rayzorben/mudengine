/**
 * The plan to get from one room to another, whole before the first step: the
 * keys the way wants (`keysWanted`), each fetched from where the realm gives
 * it (`sources.ts`) in the order they can be had, so a key behind an earlier
 * key's door comes after it; the fights it takes, each carrying this
 * character's odds and never a reason to refuse (the user, 2026-10-03); and
 * the rooms a way wants empty, cleared; and what a room's own spell on the
 * way wants carried (`stoppersWanted`), bought before the walk, since a way
 * down the Silver River without a raft is fifteen hit points a tick (todo
 * 20261021-1200-01). A route that crosses a wall is never a way, and every
 * leg is planned before the first is walked, so a one-way move is only
 * planned where the plan from its far side exists.
 * `mudengine-world` › *There is one navigation engine*.
 */
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import {
  isFetch,
  planFights,
  plannedFetches,
  planRefusalsWords,
  worseOdds,
  type NavigationOracle,
  type Plan,
  type PlannedItem,
  type PlanRefusal,
  type PlanStep
} from '../../../shared/navigation';
import {
  blockItem,
  deadlyAlong,
  describeBlock,
  itemsDemanded,
  walkable,
  type FightOdds,
  type RoomId,
  type Route,
  type RouteFetch,
  type RouteHazard,
  type RouteStep,
  type StopperCounter
} from '../../../shared/world';
import { movesOf, skillOpens, type RouteOptions, type Traveller } from '../Router';
import { routePrices } from '../../../shared/walkChoices';
import { carriedFor, namedItem, shutBy, type ItemSource } from './sources';
import { standingRequirement } from './exitFamily';
import { hurtsWithout, killsOnTheWay } from './stoppers';
import { portalRound } from './portalRound';
import { onEachWay } from '../../../shared/eachWay';
import { drawnLanding, drawnOut } from '../../../shared/randomLanding';

/** Which stopper a way buys for a room spell, and at which counter (`PlanRealm.stopperPlace`). */
export interface StopperPlace {
  item: { id: number; name: string; spent: boolean };
  room: RoomId;
  shop: string;
  /** What the counter is off the way, in moves. */
  detour: number;
}

/** What the planner reads of the realm. */
export interface PlanRealm {
  route(from: RoomId, to: RoomId, traveller: Traveller, options?: RouteOptions): Route;
  /**
   * Runs one ask of the realm, synchronously: its searches share what the
   * traveller's own functions answer about a room (`Router.asking`).
   */
  asking<T>(run: () => T): T;
  /**
   * The fewest moves this traveller can walk to `to`, priced on none of the
   * dangers, or null where none is fewer than `under` (`Router.fewestMoves`).
   */
  fewest(from: RoomId, to: RoomId, traveller: Traveller, under?: number): Route | null;
  /** What reaching each of these rooms costs, one search for all (`Router.sweepTo`). */
  sweep(
    from: RoomId,
    rooms: ReadonlySet<RoomId>,
    traveller: Traveller
  ): ReadonlyMap<RoomId, { cost: number }>;
  sources(item: number): readonly ItemSource[];
  /** Every monster that stands in the room: its lair and its residents. */
  standing(room: RoomId): readonly string[];
  /** The room's name, for a reader. */
  roomName(room: RoomId): string;
  /** Every item the realm demands on an exit and names (`Router.namedExitItems`). */
  keysNamed(): readonly number[];
  /** An item's name, for a reader. */
  itemName(item: number): string | undefined;
  /**
   * The stopper a way through `steps` buys for `spell`, at the counter least
   * off the way to the first room casting it, or null where none is sold.
   */
  stopperPlace(
    spell: number,
    from: RoomId,
    steps: readonly RouteStep[],
    traveller: Traveller
  ): StopperPlace | null;
  /**
   * Each stopper of `spell` a counter sells, by item, with the counter least
   * off the way through `steps`: what a reader is shown beside each.
   */
  stopperCounters(
    spell: number,
    from: RoomId,
    steps: readonly RouteStep[],
    traveller: Traveller
  ): ReadonlyMap<number, StopperCounter>;
}

/** Why a route is no way: the router's reason, or the walls it crosses in its own words. */
function noWay(route: Route): PlanRefusal {
  return { kind: 'no-way', why: noWayWords(route) };
}

/** Why a route is no way, in words: the router's reason, or the walls it crosses. */
function noWayWords(route: Route): string {
  return route.reason ?? (route.walls ?? []).map(describeBlock).join('; ');
}

/**
 * The keys a way wants: planned holding the items its refusal names, where
 * those alone open it, else holding every item the realm names on an exit.
 * What the way found uses and the pack lacks is wanted, so a second lock
 * nobody reached is found as well as the first. Only a refusal a door or an
 * item explains is asked: a search holding every key, for a way a level or a
 * class shuts, costs a pass of the realm and finds nothing.
 */
function keysWanted(
  realm: PlanRealm,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  direct: Route
): PlannedItem[] {
  const named = (direct.blocked ? direct.blocks : direct.walls) ?? [];
  const doors = named.some(
    (block) => block.kind === 'key' || block.kind === 'door' || block.kind === 'carry'
  );
  if (!doors) return [];
  const refused = named.map(blockItem);
  const tries: Array<readonly number[]> = [];
  if (refused.every((item) => item !== null)) tries.push(refused.map((item) => item!.id));
  tries.push(realm.keysNamed());
  for (const extra of tries) {
    const held = wayHolding(realm, from, to, traveller, extra);
    if (held !== null && held.needs.length > 0) return held.needs;
  }
  return [];
}

/**
 * Whether a fetch gets what stops a room's spell first; a quest's plan buys
 * its own (`QuestPlanner.supplyFor`). What a timed passage wants worn is
 * fetched either way: it is asked for as often as sold, and without it the
 * walk ends in the character's death.
 */
export interface Fetching {
  stoppers: boolean;
}

const FETCHES_ALL: Fetching = { stoppers: true };

/**
 * What a walkable way's room spells that hurt want carried that the pack
 * lacks (`Route.hazards[].needs`, each spell's stoppers filtered against the
 * pack by the router): one item per spell, since any one of its stoppers
 * stops it. The one a counter least off the way sells, pinned to that
 * counter (`stopperPlace`), else the first the realm names, so the refusal
 * names it. The router already priced the way round: a way still through
 * the river is one with no cheaper way round. What a timed passage wants is
 * pinned to no counter: the fish-helm is the gnome inventor's for the asking.
 */
function stoppersWanted(
  realm: PlanRealm,
  way: Route,
  from: RoomId,
  traveller: Traveller,
  fetching: Fetching
): PlannedItem[] {
  const wanted = new Map<number, PlannedItem>();
  for (const hazard of way.hazards ?? []) {
    const passage = hazard.corridor !== undefined;
    if (!hurtsWithout(hazard) || !(passage || fetching.stoppers)) continue;
    if (hazard.needs.some((item) => wanted.has(item.id))) continue;
    const place = passage ? null : realm.stopperPlace(hazard.id, from, way.steps, traveller);
    const item =
      place === null
        ? { id: hazard.needs[0]!.id, name: hazard.needs[0]!.name }
        : { id: place.item.id, name: place.item.name, at: place.room };
    wanted.set(item.id, item);
  }
  return [...wanted.values()];
}

/** A timed passage the walk outlasts, in words: what to wear, or that nothing this character can wear stops it. */
function passageWords(hazard: RouteHazard, items: string): string {
  const figures = {
    spell: hazard.spell,
    room: hazard.first?.name ?? '',
    address: hazard.first?.room ?? '',
    count: hazard.rooms,
    items
  };
  return hazard.needs.length === 0
    ? t('navigation.passageKills', figures)
    : t('navigation.passageNeeds', figures);
}

/** The stoppers a walkable way still wants, in words, for the walk's refusal. */
function stopperWords(direct: Route): string {
  return (direct.hazards ?? [])
    .filter(hurtsWithout)
    .map((hazard) => {
      const items = hazard.needs.map((item) => item.name).join(', ');
      const first = hazard.first;
      if (hazard.corridor !== undefined) return passageWords(hazard, items);
      if (first === undefined) return t('navigation.needsStopper', { spell: hazard.spell, items });
      const more = hazard.rooms - 1;
      const figures = {
        spell: hazard.spell,
        room: first.name,
        address: first.room,
        count: more,
        items
      };
      return more === 0
        ? t('navigation.needsStopperAt.only', figures)
        : more === 1
          ? t('navigation.needsStopperAt.one', figures)
          : t('navigation.needsStopperAt.many', figures);
    })
    .join('; ');
}

/**
 * Whether a plan fetching `needs` goes round a walkable way's spells rather
 * than through them: none of `needs` stops one (`keyedRound`).
 */
function goesRound(direct: Route, needs: readonly PlannedItem[]): boolean {
  const hurting = (direct.hazards ?? []).filter(hurtsWithout);
  return (
    hurting.length > 0 &&
    !hurting.some((hazard) =>
      hazard.needs.some((item) => needs.some((need) => need.id === item.id))
    )
  );
}

/** Each spell a walkable way crosses that hurts without what the pack lacks, in words. */
function spellsCrossed(direct: Route): string[] {
  return (direct.hazards ?? []).filter(hurtsWithout).map((hazard) =>
    t('navigation.crossesSpell', {
      spell: hazard.spell,
      items: hazard.needs.map((item) => item.name).join(', ')
    })
  );
}

/** Why a walkable way is refused where the plan goes round its spells through doors `needs` open. */
function roundWords(direct: Route, needs: readonly PlannedItem[]): string {
  const keys = t('navigation.roundTheSpell', { keys: needs.map((need) => need.name).join(', ') });
  return [...spellsCrossed(direct), keys].join('; ');
}

/** The stoppers a leg's walks still want (`stoppersWanted`), each once. */
function legStoppers(
  realm: PlanRealm,
  leg: Extract<Leg, { kind: 'leg' }>,
  from: RoomId,
  traveller: Traveller,
  fetching: Fetching
): PlannedItem[] {
  const wanted = new Map<number, PlannedItem>();
  for (const step of leg.steps) {
    if (step.kind !== 'walk') continue;
    for (const item of stoppersWanted(realm, step.route, from, traveller, fetching)) {
      wanted.set(item.id, item);
    }
  }
  return [...wanted.values()];
}

/**
 * The way when the pack also holds `extra`, and the items its steps use that
 * the pack does not hold; null where there is no walk, or none within
 * `within`.
 */
function wayHolding(
  realm: PlanRealm,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  extra: readonly number[],
  within?: number
): { way: Route; needs: PlannedItem[] } | null {
  const held = traveller.keys ?? [];
  const keys = [...new Set([...held, ...extra])];
  // A draw's steps end at the dice, so the keys its landings' walk uses would not be read.
  const options: RouteOptions =
    within === undefined ? { keepWayFound: true } : { within, keepWayFound: true };
  const way = realm.route(from, to, { ...traveller, keys }, options);
  return walkable(way) ? { way, needs: keysUsed(realm, way, held, traveller) } : null;
}

/**
 * The items a way's steps demand that the pack does not hold, each once, in
 * order; an exit standing open for the traveller demands nothing
 * (`standingRequirement`, todo 62), nor a lock the party picks or bashes
 * (`skillOpens`).
 */
function keysUsed(
  realm: PlanRealm,
  way: Route,
  held: readonly number[],
  traveller: Traveller
): PlannedItem[] {
  const needs = new Map<number, PlannedItem>();
  for (const step of way.steps) {
    const standing = standingRequirement(step.requirement, step.from, step.direction, traveller);
    if (skillOpens(standing, traveller)) continue;
    const ids = itemsDemanded(standing);
    for (const id of ids) {
      if (held.includes(id) || needs.has(id)) continue;
      needs.set(id, namedItem(realm, id));
    }
  }
  return [...needs.values()];
}

/**
 * What a fight adds to a plan, in steps: the traveller's `fightCost`, and on top of it the
 * odds (the user, 2026-10-03): nothing where the fight is survived at least
 * `openAbove` of the time, rising to `survivalCost` where it never is or is
 * not worked out yet. Capped, so a fight and a rest after it is walked into
 * rather than walked round the long way. The one place the odds count.
 */
function fightPrice(count: number, odds: FightOdds, traveller: Traveller): number {
  const { fightCost } = routePrices(traveller.prices);
  const { survivalCost } = tuning().world;
  const { openAbove } = tuning().combat;
  const short =
    odds.kind === 'win' ? 0 : odds.kind === 'unread' ? 1 : (openAbove - odds.survives) / openAbove;
  return count * fightCost + Math.round(survivalCost * Math.min(1, Math.max(0, short)));
}

/** The fights a step takes: a summoner first where one brings the monster. */
function fightsOf(source: ItemSource): string[] {
  if (source.kind !== 'kill') return [];
  return source.summon !== undefined && 'by' in source.summon
    ? [source.summon.by, source.monster]
    : [source.monster];
}

/** Whether the source is a kill in a room the monster's group only wanders into. */
function wanders(source: ItemSource): boolean {
  return source.kind === 'kill' && source.wander === true;
}

type Leg =
  { kind: 'leg'; steps: PlanStep[]; cost: number } | { kind: 'refused'; refusal: PlanRefusal };

/**
 * The walk from one room to another holding these items, split at every way
 * through that wants its room empty (`nomonsters`): walk there, clear it,
 * walk on. The clear carries the worst of its fights.
 */
function walk(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  known?: Route
): Leg {
  if (from === to) return { kind: 'leg', steps: [], cost: 0 };
  const route = known ?? realm.route(from, to, traveller);
  if (!walkable(route)) return { kind: 'refused', refusal: noWay(route) };
  const kills = route.hazards?.find(killsOnTheWay);
  if (kills !== undefined) {
    return { kind: 'refused', refusal: { kind: 'no-way', why: passageWords(kills, '') } };
  }
  // A slice is its steps and its share of the cost; the walls and hazards are the whole route's.
  const part = (start: number, end: number): PlanStep => ({
    kind: 'walk',
    route: {
      steps: route.steps.slice(start, end),
      cost: (route.cost * (end - start)) / Math.max(1, route.steps.length),
      blocked: false
    }
  });
  const steps: PlanStep[] = [];
  let cost = route.cost;
  let start = 0;
  for (const [index, step] of route.steps.entries()) {
    if (!(step.requirement?.gates ?? []).some((gate) => gate.kind === 'empty-room')) continue;
    const room = step.from;
    const monsters = [...realm.standing(room)];
    // Nobody standing there: the way is open as it is.
    if (monsters.length === 0) continue;
    const odds = oddsOf(oracle, monsters, room);
    if (index > start) steps.push(part(start, index));
    steps.push({ kind: 'clear', room, name: realm.roomName(room), monsters, odds });
    cost += fightPrice(1, odds, traveller);
    start = index;
  }
  // Unsplit, the walk is the route whole, with its hazards and its alternatives.
  steps.push(start === 0 ? { kind: 'walk', route } : part(start, route.steps.length));
  return { kind: 'leg', steps, cost };
}

/** What getting the item at a source adds for its fights (`fightPrice`). */
function sourceFights(source: ItemSource, step: PlanStep, traveller: Traveller): number {
  return step.kind === 'kill' ? fightPrice(fightsOf(source).length, step.odds, traveller) : 0;
}

/** The worst of these fights where they stand. */
function oddsOf(oracle: NavigationOracle, monsters: readonly string[], room: RoomId): FightOdds {
  return monsters
    .map((monster) => oracle.fight(monster, room))
    .reduce((worst, odds) => worseOdds(worst, odds));
}

/** How telling a refusal is, so the one said for an item is the most useful. */
function weight(refusal: PlanRefusal): number {
  switch (refusal.kind) {
    case 'purse':
      return 5;
    case 'out-of-reach':
      return 4;
    case 'wants':
      return 3;
    case 'unearned':
      return 2;
    case 'no-way':
      return 1;
    case 'no-source':
      return 0;
    default: {
      const never: never = refusal;
      return never;
    }
  }
}

/** The step that gets the item at a source; a kill carries the odds of its fights. */
function actionAt(
  realm: PlanRealm,
  oracle: NavigationOracle,
  source: ItemSource,
  item: PlannedItem
): PlanStep {
  switch (source.kind) {
    case 'buy':
      return { kind: 'buy', item, room: source.room };
    case 'ask': {
      const wants = carriedFor(source).map((id) => namedItem(realm, id));
      return {
        kind: 'ask',
        item,
        room: source.room,
        say: source.say,
        ...(wants.length === 0 ? {} : { wants })
      };
    }
    case 'kill':
      return {
        kind: 'kill',
        item,
        monster: source.monster,
        room: source.room,
        roomName: realm.roomName(source.room),
        ...(source.summon === undefined ? {} : { summon: source.summon }),
        odds: oddsOf(oracle, fightsOf(source), source.room)
      };
    default: {
      const never: never = source;
      return never;
    }
  }
}

export function plan(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  options: RouteOptions = {},
  fetching: Fetching = FETCHES_ALL
): Plan {
  return realm.asking(() => {
    const direct = realm.route(from, to, traveller, options);
    return planAfter(realm, oracle, direct, from, to, traveller, fetching, options);
  });
}

/**
 * The walk from one room to another with what is held now: the direct route,
 * where the plan fetches nothing, carrying the fights of the rooms it wants
 * emptied (`fights`) for the panel to show and the walk to fight. A plan that
 * fetches first is no walk yet: refused, with the planned way, its keys in
 * order and its fights (`unlocks`) for whoever fetches them. A quest's plan
 * buys a way's stoppers itself (`fetching`).
 */
export function leg(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  options: RouteOptions = {},
  fetching: Fetching = FETCHES_ALL
): Route {
  return realm.asking(() => {
    const asked = legAsked(realm, oracle, from, to, traveller, options, fetching);
    return options.drawOn === true
      ? onEachWay(asked, (way) => walkedOn(realm, way, traveller))
      : asked;
  });
}

/**
 * A way ending in a random landing with the walk on from there, for a reader
 * (`drawnOut`): from the middle room it lands in, holding what the way
 * fetches. As it is where the realm has no way on from that room.
 */
function walkedOn(realm: PlanRealm, way: Route, traveller: Traveller): Route {
  const jump = way.steps.at(-1);
  const room = jump === undefined ? null : drawnLanding(jump);
  if (way.blocked || jump === undefined || room === null) return { ...way };
  const fetched = (way.needs ?? []).map((item) => item.id);
  const holding = { ...traveller, keys: [...(traveller.keys ?? []), ...fetched] };
  const on = realm.route(room, jump.to, holding);
  return walkable(on) ? drawnOut(way, { room, name: realm.roomName(room) }, on) : { ...way };
}

/** Whether a read carries every other way: not the one the panel opens on, which leaves them to the next. */
function readsWhole(options: RouteOptions): boolean {
  return options.alternatives === true && options.first !== true;
}

/** `leg`, inside its one ask of the realm: the answer, and for a reader the way around its portals. */
function legAsked(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  options: RouteOptions,
  fetching: Fetching
): Route {
  const answer = legAnswer(realm, oracle, from, to, traveller, options, fetching);
  if (!readsWhole(options)) return answer;
  // What a refused walk offers in its place is the way whose portals are gone around.
  const shown = answer.blocked ? (answer.unlocks ?? answer.direct) : answer;
  if (shown === undefined) return answer;
  const round = portalRound(
    (walker) => roundPlan(realm, oracle, from, to, walker),
    shown,
    traveller,
    realm.roomName(from)
  );
  return round === null ? answer : { ...answer, roundPortal: round };
}

/**
 * The trip for `walker`, some portals shut to it (`portalRound`): walked with
 * what is held, its hazards on it for the reader to tick, else its keys and
 * items fetched first. Null where neither can be. No draw is weighed against
 * a way that arrives, since a way ending at the dice is not offered.
 */
function roundPlan(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  walker: Traveller
): Route | null {
  const direct = realm.route(from, to, walker, { keepWayFound: true });
  if (walkable(direct)) return direct;
  const made = planAfter(realm, oracle, direct, from, to, walker);
  return made.kind === 'refused' ? null : keyedRoute(realm, made);
}

/** What `leg` answers but for the way around a portal (`legAsked`). */
function legAnswer(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  options: RouteOptions,
  fetching: Fetching
): Route {
  const asked = realm.route(from, to, traveller, options);
  const reads = options.alternatives === true;
  // The read the panel opens on leaves the counters and the way through keys to the next.
  const whole = readsWhole(options);
  // The way walked: the router's, or the walk round a spell whose stopper cannot be had (`dryRound`).
  const { made, walked: direct } = wayAfter(
    realm,
    oracle,
    asked,
    from,
    to,
    traveller,
    fetching,
    options
  );
  const keyed = made.kind === 'refused' ? null : keyedRoute(realm, made);
  // For a reader, the most direct way rides on every answer, a refusal too: it is the way shown.
  const most = reads ? mostDirect(realm, oracle, from, to, traveller, direct, keyed) : undefined;
  const shortest = most === undefined ? {} : { direct: most };
  if (made.kind === 'refused') {
    return { ...refusedLeg(direct, planRefusalsWords(made.refusals, t)), ...shortest };
  }
  if (keyed !== null) {
    // A walkable way that fetches first wants a stopper, or keys to a way round
    // its spells; a blocked one, its keys. A stopper's spells ride on the
    // offer, so a reader can tick it (`itemsWanted`): the plan's own last walk
    // holds it and names none. A way round crosses none of them.
    if (walkable(direct)) {
      const needs = keyed.needs ?? [];
      if (goesRound(direct, needs)) {
        return { ...refusedLeg(direct, roundWords(direct, needs)), unlocks: keyed, ...shortest };
      }
      // For a reader, each stopper carries the counter that sells it.
      const hazards = whole ? withCounters(realm, direct, from, traveller) : direct.hazards;
      const unlocks = hazards === undefined ? keyed : { ...keyed, hazards };
      return { ...refusedLeg(direct, stopperWords(direct)), unlocks, ...shortest };
    }
    return { ...refusedLeg(direct, noWayWords(direct)), unlocks: keyed, ...shortest };
  }
  const fights = planFights(made);
  const walked = fights.length === 0 ? direct : { ...direct, fights };
  const fought = most === direct.direct ? walked : { ...walked, ...shortest };
  // Fetching nothing, the plan walked the direct route as it was. For a
  // reader, a way through a door the walk went round is weighed.
  if (!(whole && direct.keysAhead === true)) return fought;
  const offered = keyedOffer(realm, oracle, from, to, traveller, direct);
  return {
    ...fought,
    keysWeighed: true as const,
    ...(offered === null ? {} : { unlocks: offered })
  };
}

/**
 * A plan that fetches, as one route with its keys in order (`Route.needs`)
 * and where each is fetched along it (`Route.fetches`); null for a walk.
 */
function keyedRoute(realm: PlanRealm, made: Extract<Plan, { kind: 'plan' }>): Route | null {
  const needs = made.steps.flatMap((step) => (isFetch(step) ? [step.item] : []));
  if (needs.length === 0) return null;
  const fights = planFights(made);
  let after = 0;
  const fetches = plannedFetches(made).map(({ step, moves }): RouteFetch => {
    after += moves;
    return {
      item: { id: step.item.id, name: step.item.name },
      roomName: realm.roomName(step.room),
      after,
      ...(step.kind === 'ask' && step.wants !== undefined
        ? { wants: step.wants.map((item) => item.id) }
        : {}),
      ...(step.kind === 'kill' ? { how: step.kind, monster: step.monster } : { how: step.kind })
    };
  });
  return {
    steps: made.steps.flatMap((step) => (step.kind === 'walk' ? step.route.steps : [])),
    cost: made.cost,
    blocked: false,
    needs,
    fetches,
    ...(fights.length === 0 ? {} : { fights })
  };
}

/** A last walk nothing reaches, for a plan whose most direct way on is shut. */
const NO_WALK: Route = { steps: [], cost: 0, blocked: true };

/**
 * The most direct way through doors the pack holds no key for (the user,
 * 2026-12-10): the fewest moves holding every key the realm names, with each
 * key it uses fetched first and the walk on from the last of them the fewest
 * moves again, where all of that together is fewer than `under` (Ray,
 * 2026-12-14: 292 steps with the fetches was shown as more direct than 157).
 * A key that cannot be had is left out and the way asked again,
 * `DIRECT_TRIES` times at most, so one door nobody opens does not hide a
 * longer way whose key is sold. Null where no such way is shorter or it uses
 * no key the pack lacks.
 */
function directOffer(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  under: number
): Route | null {
  const held = traveller.keys ?? [];
  const named = new Set(realm.keysNamed());
  for (let tried = 0; tried < DIRECT_TRIES; tried += 1) {
    const keys = [...new Set([...held, ...named])];
    const way = realm.fewest(from, to, { ...traveller, keys }, under);
    if (way === null) return null;
    const needs = keysUsed(realm, way, held, traveller);
    if (needs.length === 0) return null;
    const made = planKeys(
      realm,
      oracle,
      from,
      to,
      traveller,
      needs,
      FETCHES_ALL,
      (at, holding) => realm.fewest(at, to, holding) ?? NO_WALK
    );
    if (made.kind === 'refused') {
      const lacking = made.refusals
        .flatMap((each) => ('item' in each ? [each.item.id] : []))
        .filter((id) => named.has(id));
      // Refused for the walk itself, or for something no door on the way asked for.
      if (lacking.length === 0) return null;
      for (const id of lacking) named.delete(id);
      continue;
    }
    const keyed = keyedRoute(realm, made);
    // The fetches walked count: the way itself was fewer, the walk to its keys may not be.
    if (keyed === null || movesOf(keyed.steps) >= under) return null;
    // What the rooms of the walk on cast rides with it, so a reader can tick what stops it.
    const walkOn = made.steps.at(-1);
    const hazards = walkOn?.kind === 'walk' ? walkOn.route.hazards : undefined;
    return { ...keyed, fewest: true, ...(hazards === undefined ? {} : { hazards }) };
  }
  return null;
}

/** How many ways the most direct way through doors is asked for, a key that cannot be had left out each time. */
const DIRECT_TRIES = 3;

/**
 * The most direct way a reader is shown beside a plan: through doors whose
 * keys can be had, where that is fewer moves (`directOffer`), else the
 * router's own fewest moves with what is held (`Route.direct`), if any.
 * What it has to beat is the fewest moves walked with what is held, else the
 * plan's walk with its fetches (`keyed`), else nothing. Two rooms
 * nothing joins are not searched again.
 */
function mostDirect(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  direct: Route,
  keyed: Route | null
): Route | undefined {
  if ((direct.blocks ?? []).some((block) => block.kind === 'unreachable')) return undefined;
  const beaten = walkable(direct) ? (direct.direct ?? direct) : keyed;
  const under = beaten === null ? Infinity : movesOf(beaten.steps);
  return directOffer(realm, oracle, from, to, traveller, under) ?? direct.direct;
}

/**
 * A way's hazards, each stopper of a spell that hurts carrying the counter
 * least off the way that sells it (`PlanRealm.stopperCounters`).
 */
function withCounters(
  realm: PlanRealm,
  way: Route,
  from: RoomId,
  traveller: Traveller
): RouteHazard[] | undefined {
  return way.hazards?.map((hazard) => {
    if (!hurtsWithout(hazard)) return hazard;
    const counters = realm.stopperCounters(hazard.id, from, way.steps, traveller);
    return {
      ...hazard,
      needs: hazard.needs.map((item) => {
        const counter = counters.get(item.id);
        return counter === undefined ? item : { ...item, counter };
      })
    };
  });
}

/** The way through doors a walkable route went round, as one route (`keyedPlan`). */
function keyedOffer(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  direct: Route
): Route | null {
  const made = keyedPlan(realm, oracle, from, to, traveller, direct);
  return made === null ? null : keyedRoute(realm, made);
}

/**
 * The way through doors a walkable route went round where every key on it is
 * bought (todo 02), for a player's walk to take on its own: the route and the
 * plan whose buys get the keys. Null where the direct route meets no keyed
 * door, or the way through wants a key asked for or killed for. `direct` is
 * the route about to be walked from `from`, which the offer has to beat: the
 * asker holds it, and planning it here again was a search of the realm a press.
 */
export function boughtOffer(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  direct: Route
): { way: Route; plan: Extract<Plan, { kind: 'plan' }> } | null {
  if (!walkable(direct) || direct.keysAhead !== true) return null;
  // Weighed for the reader who pressed Walk on it, and no way through beat it (`Route.keysWeighed`).
  if (direct.keysWeighed === true && direct.unlocks === undefined) return null;
  const made = keyedPlan(realm, oracle, from, to, traveller, direct);
  if (made === null || !made.steps.every((step) => !isFetch(step) || step.kind === 'buy')) {
    return null;
  }
  const way = keyedRoute(realm, made);
  return way === null ? null : { way, plan: made };
}

/**
 * The plan through doors a walkable route went round, where fetching their
 * keys and walking through beats it by `alternativeMinSteps`, the fetches
 * priced as the plan walks them (todo 805: 155 steps round against one
 * through the black star key's door).
 */
function keyedPlan(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  direct: Route
): Extract<Plan, { kind: 'plan' }> | null {
  const { alternativeMinSteps } = tuning().world;
  const beat = direct.cost - alternativeMinSteps;
  if (beat <= 0) return null;
  // Bounded by what would have to be beaten: the search expands only rooms the margin leaves in.
  // Never the direct route's own rooms again.
  const made = throughNamedKeys(realm, oracle, from, to, traveller, beat, (way) => {
    const same =
      way.steps.length === direct.steps.length &&
      way.steps.every((step, index) => step.to === direct.steps[index]?.to);
    return !same;
  });
  return made === null || made.cost > beat ? null : made;
}

/**
 * The plan through the doors on the way holding every key the realm names,
 * its keys fetched first; null where that way uses none, `takes` refuses it,
 * a lair on it is expected to kill, or the keys cannot be had.
 */
function throughNamedKeys(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  within: number | undefined,
  takes: (way: Route) => boolean
): Extract<Plan, { kind: 'plan' }> | null {
  const held = wayHolding(realm, from, to, traveller, realm.keysNamed(), within);
  if (held === null || held.needs.length === 0) return null;
  const { way } = held;
  if (deadlyAlong(way) || !takes(way)) return null;
  const made = planKeys(realm, oracle, from, to, traveller, held.needs);
  return made.kind === 'refused' ? null : made;
}

/**
 * A walk refused for `reason`, keeping beside it what the router found: why
 * it was refused, or the walls a walked way crosses, which the reason names.
 */
function refusedLeg(direct: Route, reason: string): Route {
  const blocks = direct.blocked ? direct.blocks : direct.walls;
  // The way off a stopper's rooms, for a loop leg's trace, whatever refused it.
  const dry = direct.withoutStopper;
  return {
    steps: [],
    cost: 0,
    blocked: true,
    reason,
    ...(blocks === undefined ? {} : { blocks }),
    ...(dry === undefined ? {} : { withoutStopper: dry })
  };
}

/** The plan once the direct way is known. */
function planAfter(
  realm: PlanRealm,
  oracle: NavigationOracle,
  direct: Route,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  fetching: Fetching = FETCHES_ALL,
  options: RouteOptions = {}
): Plan {
  return wayAfter(realm, oracle, direct, from, to, traveller, fetching, options).made;
}

/**
 * The plan once the direct way is known, and the route it walks fetching
 * nothing: `direct`, or the walk round the spell that took its place (`dryRound`).
 */
function wayAfter(
  realm: PlanRealm,
  oracle: NavigationOracle,
  direct: Route,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  fetching: Fetching,
  options: RouteOptions
): { made: Plan; walked: Route } {
  const as = (made: Plan): { made: Plan; walked: Route } => ({ made, walked: direct });
  if (walkable(direct)) {
    const stoppers = stoppersWanted(realm, direct, from, traveller, fetching);
    if (stoppers.length === 0) return as(finish(realm, oracle, from, to, traveller, [], 0, direct));
    const fetched = planKeys(realm, oracle, from, to, traveller, stoppers, fetching);
    if (fetched.kind !== 'refused' || !unobtainable(fetched.refusals)) return as(fetched);
    const round = keyedRound(realm, oracle, from, to, traveller);
    const dry = dryRound(realm, direct, from, to, traveller, fetching, options);
    const walked = dry === null ? null : finish(realm, oracle, from, to, traveller, [], 0, dry);
    if (dry !== null && walked?.kind === 'plan' && (round === null || walked.cost <= round.cost)) {
      const roundSpell = [...spellsCrossed(direct), t('navigation.walksRoundSpell')].join('; ');
      return { made: walked, walked: { ...dry, roundSpell } };
    }
    return as(round ?? fetched);
  }
  const needs = keysWanted(realm, from, to, traveller, direct);
  if (needs.length === 0) return as({ kind: 'refused', refusals: [noWay(direct)] });
  return as(planKeys(realm, oracle, from, to, traveller, needs, fetching));
}

/**
 * Where nobody can get the stopper a walkable way's spell wants, the walk
 * that never enters a room casting it (`stopperRooms`, walled for the
 * traveller) and so wants none; null where there is none. The router may
 * prefer the river when a raft is only priced, never had: from the White
 * Marble Corridor (6/866) the Bridge's `jump west` into the Silver River
 * beat a walk of 124 steps round it to the Fortress (15/335), and the leg was
 * refused for a raft nobody sells this side of it (2026-12-27).
 */
function dryRound(
  realm: PlanRealm,
  direct: Route,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  fetching: Fetching,
  options: RouteOptions
): Route | null {
  const hurting = (direct.hazards ?? []).filter(hurtsWithout);
  if (hurting.length === 0) return null;
  const way = realm.route(from, to, traveller, { ...options, dryOf: hurting });
  if (!walkable(way)) return null;
  return stoppersWanted(realm, way, from, traveller, fetching).length === 0 ? way : null;
}

/**
 * Where the stopper a walkable way's spell wants is out of reach, the way
 * through doors round the spell, its keys fetched first; null where none
 * opens one or the way still wants a stopper. Stock MajorMUD, from the Shadow
 * Fist Temple to Silvermere with no picklocks: the Silver River wants a raft
 * sold only past it, and Rhudaur's Massive Doors take the dark monks' black
 * serpent key (Ray, 2026-11-27).
 */
function keyedRound(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller
): Extract<Plan, { kind: 'plan' }> | null {
  return throughNamedKeys(
    realm,
    oracle,
    from,
    to,
    traveller,
    undefined,
    (way) => stoppersWanted(realm, way, from, traveller, FETCHES_ALL).length === 0
  );
}

/**
 * Whether a refusal says the item cannot be had at all. A purse or a fight
 * still being worked out may change, so those keep the stopper's refusal.
 */
function unobtainable(refusals: readonly PlanRefusal[]): boolean {
  return refusals.every(
    (refusal) =>
      refusal.kind === 'out-of-reach' ||
      refusal.kind === 'unearned' ||
      refusal.kind === 'wants' ||
      refusal.kind === 'no-source'
  );
}

/** The walk on to the goal from where the last key was fetched, holding them all. */
type LastWalk = (from: RoomId, holding: Traveller) => Route;

/** The plan that fetches these keys, cheapest first, else in every order of a few. */
function planKeys(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  needs: readonly PlannedItem[],
  fetching: Fetching = FETCHES_ALL,
  last?: LastWalk
): Plan {
  const greedy = acquire(realm, oracle, from, to, traveller, needs, null, fetching, last);
  if (greedy.kind === 'plan' || needs.length > ORDERS_TRIED) return greedy;
  /*
   * The cheapest key first can lead past a one-way move that strands the next
   * one: with a few keys, every order is tried before the way is refused.
   */
  for (const order of orders(needs)) {
    const fixed = acquire(realm, oracle, from, to, traveller, order, order, FETCHES_ALL, last);
    if (fixed.kind === 'plan') return fixed;
  }
  return greedy;
}

/** How many keys a plan tries every order of, when the cheapest-first order fails. */
const ORDERS_TRIED = 3;

/** Every order of a few items. */
function orders(items: readonly PlannedItem[]): PlannedItem[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    orders([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])
  );
}

/** The keys to the way to the first of these rooms that names any not already wanted. */
function doorKeys(
  realm: PlanRealm,
  from: RoomId,
  traveller: Traveller,
  rooms: readonly RoomId[],
  wanted: readonly PlannedItem[]
): PlannedItem[] {
  for (const room of rooms.slice(0, tuning().world.doorsTried)) {
    const keys = keysWanted(
      realm,
      from,
      room,
      traveller,
      realm.route(from, room, traveller)
    ).filter((key) => !wanted.some((item) => item.id === key.id));
    if (keys.length > 0) return keys;
  }
  return [];
}

/**
 * Fetches every wanted item, from where each can be had holding what is held
 * by then, then walks on. `order` fixes which item comes next; without it the
 * cheapest to get comes next. The pack keeps the traveller's own `packKnown`:
 * a key planned is held for certain, and the rest of the pack is no better
 * known for it. `last` plans the walk on from the last fetch where it is not
 * the router's priced way.
 */
function acquire(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  needs: readonly PlannedItem[],
  order: readonly PlannedItem[] | null,
  fetching: Fetching = FETCHES_ALL,
  last?: LastWalk
): Plan {
  const held = [...(traveller.keys ?? [])];
  let at = from;
  let cost = 0;
  const steps: PlanStep[] = [];
  let wanted: PlannedItem[] = [...needs];
  // The items fetched only to be given for another, and the keys to the way to one.
  const givenFor = new Set<number>();
  while (wanted.length > 0) {
    const holding: Traveller = { ...traveller, keys: [...held] };
    const why = new Map<number, PlanRefusal>();
    const refuse = (refusal: PlanRefusal & { item: PlannedItem }): void => {
      const known = why.get(refusal.item.id);
      if (known === undefined || weight(refusal) > weight(known)) why.set(refusal.item.id, refusal);
    };
    // Every source priced with one sweep; the full leg is planned only for the
    // cheapest that this character can have, in price order.
    const candidates: Array<{
      item: PlannedItem;
      source: ItemSource;
      price: number;
      step: PlanStep;
    }> = [];
    /*
     * What an ask hands an item over for that is not held, fetched in a later
     * round: the opal brooch before the sleazy shopkeeper's glowing key
     * (Festus, 2026-12-11).
     */
    const firsts: PlannedItem[] = [];
    // Where such an item is had and the way there is shut.
    const behind: RoomId[] = [];
    // In a fixed order, the item at the position of how many are fetched so far.
    const fetched = needs.length - wanted.length;
    const next = order === null ? wanted : wanted.filter((item) => item.id === order[fetched]?.id);
    for (const item of next) {
      // A stopper is pinned to the counter least off the way (`stopperPlace`).
      const sources = realm
        .sources(item.id)
        .filter((source) => item.at === undefined || source.room === item.at);
      if (sources.length === 0) refuse({ kind: 'no-source', item });
      const reach = realm.sweep(at, new Set(sources.map((source) => source.room)), holding);
      const had: typeof candidates = [];
      for (const source of sources) {
        const shut = shutBy(source, holding, item, realm);
        if (shut !== null) {
          refuse(shut);
          const wants = shut.kind === 'wants' ? shut.wants : [];
          firsts.push(
            ...wants.filter((each) => ![...wanted, ...firsts].some((known) => known.id === each.id))
          );
          continue;
        }
        const priced = source.room === at ? { cost: 0 } : reach.get(source.room);
        if (priced === undefined || priced.cost >= tuning().world.wallCost) {
          refuse({ kind: 'out-of-reach', item });
          if (givenFor.has(item.id)) behind.push(source.room);
          continue;
        }
        if (source.kind === 'buy' && oracle.affords(item.id, source.room) === false) {
          refuse({ kind: 'purse', item });
          continue;
        }
        const step = actionAt(realm, oracle, source, item);
        had.push({
          item,
          source,
          price: priced.cost + sourceFights(source, step, holding),
          step
        });
      }
      // A room the dropper only wanders into is taken only when no other
      // source of that item is in reach.
      const placed = had.filter((candidate) => !wanders(candidate.source));
      candidates.push(...(placed.length > 0 ? placed : had));
    }
    candidates.sort((a, b) => a.price - b.price);
    let best: {
      item: PlannedItem;
      source: ItemSource;
      leg: Extract<Leg, { kind: 'leg' }>;
      price: number;
      step: PlanStep;
    } | null = null;
    // The stoppers a leg to a source wants first, fetched in a later round.
    const stoppers: PlannedItem[] = [];
    for (const candidate of candidates) {
      const leg = walk(realm, oracle, at, candidate.source.room, holding);
      if (leg.kind === 'refused') {
        refuse({ kind: 'out-of-reach', item: candidate.item });
        continue;
      }
      /*
       * A leg across a room spell nothing held stops is no way to fetch
       * anything (todo 20261021-1200-01): its stopper is wanted first where
       * the realm gives one, so the raft is bought before the key across the
       * water; a counter across the water is out of reach.
       */
      const crossed = legStoppers(realm, leg, at, holding, fetching);
      const fresh = crossed.filter(
        (item) =>
          !held.includes(item.id) &&
          !wanted.some((each) => each.id === item.id) &&
          !stoppers.some((each) => each.id === item.id)
      );
      if (crossed.length > 0) {
        const unsourced = fresh.find((item) => realm.sources(item.id).length === 0);
        if (unsourced !== undefined) refuse({ kind: 'no-source', item: unsourced });
        else if (fresh.length === 0) refuse({ kind: 'out-of-reach', item: candidate.item });
        else stoppers.push(...fresh);
        continue;
      }
      best = {
        ...candidate,
        leg,
        price: leg.cost + sourceFights(candidate.source, candidate.step, holding)
      };
      break;
    }
    if (best === null) {
      const ahead = [
        ...stoppers,
        ...firsts.filter((item) => !stoppers.some((each) => each.id === item.id))
      ];
      /*
       * An item to be given that lies behind a door wants that door's keys
       * first: the dark blue orb the sleazy shopkeeper takes for the moldy
       * key drops in the archmage's tower, behind the glowing key's door.
       * Only for such an item, since each way asked is a search of the realm.
       */
      const keys =
        ahead.length > 0 || order !== null ? [] : doorKeys(realm, at, holding, behind, wanted);
      if (ahead.length + keys.length > 0 && order === null) {
        for (const item of [...firsts, ...keys]) givenFor.add(item.id);
        wanted = [...wanted, ...ahead, ...keys];
        continue;
      }
      return {
        kind: 'refused',
        refusals: wanted.map((item) => why.get(item.id) ?? { kind: 'out-of-reach', item })
      };
    }
    const chosen = best;
    steps.push(...chosen.leg.steps, chosen.step);
    cost += chosen.price;
    // What the words take is gone once they are said: one of each.
    for (const taken of chosen.source.kind === 'ask' ? (chosen.source.takes ?? []) : []) {
      const index = held.indexOf(taken);
      if (index >= 0) held.splice(index, 1);
    }
    held.push(chosen.item.id);
    at = chosen.source.room;
    wanted = wanted.filter((item) => item.id !== chosen.item.id);
  }
  const holding: Traveller = { ...traveller, keys: held };
  return finish(realm, oracle, at, to, holding, steps, cost, last?.(at, holding));
}

/** The last walk, holding everything fetched; `known` where the router already answered it. */
function finish(
  realm: PlanRealm,
  oracle: NavigationOracle,
  from: RoomId,
  to: RoomId,
  traveller: Traveller,
  steps: PlanStep[],
  cost: number,
  known?: Route
): Plan {
  const last = walk(realm, oracle, from, to, traveller, known);
  if (last.kind === 'refused') return { kind: 'refused', refusals: [last.refusal] };
  return { kind: 'plan', steps: [...steps, ...last.steps], cost: cost + last.cost };
}
