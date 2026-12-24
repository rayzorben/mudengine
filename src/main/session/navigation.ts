/**
 * The navigation engine for one character: the plan from where it stands
 * (`world/navigation/plan.ts`), with the fights weighed against `openAbove`
 * (`unfoughtShare`), which prices them (`fightPrice`), and the counters priced
 * against the purse. Every automation that goes somewhere asks this.
 * `mudengine-world` › *There is one navigation engine*.
 */
import { tuning } from '../app/tuning';
import type { CharacterTracker } from '../parse/CharacterTracker';
import { boughtOffer, leg, plan } from '../world/navigation/plan';
import { leverTurnRealmOf, leverTurns } from '../world/navigation/leverTurn';
import { planRealmOf } from '../world/navigation/realm';
import { shutPortals } from '../world/navigation/portalRound';
import { nearestAhead } from '../world/navigation/rejoin';
import type { RouteOptions, Traveller, WorldGraph } from '../world/WorldGraph';
import { affordsWith, purseOf } from '../world/navigation/purse';
import { fightOdds } from '../world/fightOdds';
import type { CharacterState } from '../../shared/character';
import type { NavigationOracle, Plan } from '../../shared/navigation';
import type { PortalsShut } from '../../shared/portalsShut';
import type { LeverTurn } from '../../shared/walk';
import {
  roomAddress,
  roomId,
  type Requirement,
  type RoomId,
  type Route,
  type RouteStep,
  type WorldRoom
} from '../../shared/world';
import type { Errands } from './Errands';
import { KeptUnder } from './keptUnder';
import type { OddsReader } from './OddsBook';

export interface NavigationParts {
  world():
    | Pick<
        WorldGraph,
        | 'route'
        | 'asking'
        | 'budgeted'
        | 'sweepTo'
        | 'itemSources'
        | 'byId'
        | 'lairOf'
        | 'shop'
        | 'priceAt'
        | 'residentEntities'
        | 'item'
        | 'namedExitItems'
        | 'withinSteps'
        | 'stoppersOf'
        | 'stockingPlaces'
        | 'nearest'
        | 'leversFor'
      >
    | undefined;
  tracker: Pick<CharacterTracker, 'current'>;
  errands: Pick<Errands, 'travellerNow' | 'reachKey' | 'priceAt'>;
  odds(): OddsReader;
}

export class Navigation {
  /** The sweeps `withinNow` keeps, for one realm, one tuning and one `reachKey`. */
  private readonly sweeps = new KeptUnder<ReadonlyMap<RoomId, number>>(
    () => tuning().world.keptSweeps
  );
  /** The one whole-realm sweep kept (`withinNow`), by its key in `sweeps`. */
  private whole: string | null = null;

  constructor(private readonly parts: NavigationParts) {}

  /**
   * The plan from where the character stands to `to`, or null while unplaced
   * or worldless; `shut` are the portals the way it is for goes around.
   */
  planTo(to: RoomId, shut?: PortalsShut): Plan | null {
    const world = this.parts.world();
    const state = this.parts.tracker.current;
    const here = roomAddress(state.room);
    if (world === undefined || here === null) return null;
    const now = this.parts.errands.travellerNow(state);
    const traveller = shut === undefined ? now : shutPortals(now, shut);
    return plan(planRealmOf(world), this.oracle(world), here, to, traveller);
  }

  /**
   * The walk between two rooms for this traveller with what it holds now
   * (`leg`): refused where the way first wants a key fetched, or a fight on
   * it is lost. Null while worldless.
   */
  leg(from: RoomId, to: RoomId, traveller: Traveller, options: RouteOptions = {}): Route | null {
    const world = this.parts.world();
    if (world === undefined) return null;
    return leg(planRealmOf(world), this.oracle(world), from, to, traveller, options);
  }

  /**
   * The way to where `direct` ends through doors it goes round, every key on
   * it bought (`boughtOffer`); null where none, or where `direct` is not a
   * route from the room stood in, which the walker refuses as stale. Where
   * `direct` goes around portals, so does the way bought.
   */
  boughtTo(direct: Route): ReturnType<typeof boughtOffer> {
    const world = this.parts.world();
    const state = this.parts.tracker.current;
    const here = roomAddress(state.room);
    const to = direct.steps.at(-1)?.to;
    if (world === undefined || here === null || to === undefined) return null;
    if (direct.steps[0]?.from !== here) return null;
    const { portalsShut } = direct;
    const now = this.parts.errands.travellerNow(state);
    const traveller = portalsShut === undefined ? now : shutPortals(now, portalsShut);
    const realm = planRealmOf(world);
    const bought = boughtOffer(realm, this.oracle(world), here, to, traveller, direct);
    if (bought === null || portalsShut === undefined) return bought;
    return { ...bought, way: { ...bought.way, portalsShut } };
  }

  /**
   * Every room a traveller can walk to within `steps` moves, with the fewest
   * moves to each; an exit it cannot take, or one priced at `wallCost`, is
   * skipped (`Router.withinSteps`). Empty while worldless.
   */
  within(from: RoomId, steps: number, traveller: Traveller): ReadonlyMap<RoomId, number> {
    return this.parts.world()?.withinSteps(from, steps, traveller) ?? new Map();
  }

  /** Where a walk of `steps` turns off for a lever before its way (`leverTurns`); none while worldless. */
  leverTurns(steps: readonly RouteStep[], traveller: Traveller): LeverTurn[] {
    const world = this.parts.world();
    if (world === undefined) return [];
    return world.asking(() => leverTurns(leverTurnRealmOf(world), steps, traveller));
  }

  /**
   * `within` for the character as `state` stands (`travellerNow`), kept while
   * the realm, the tuning and what decides a way (`Errands.reachKey`) are the
   * same: the hunting survey sweeps the whole realm and each spot's rooms
   * again on every ask, about 90ms a whole-realm sweep on GreaterMUD
   * (2026-10-06). At most `world.keptSweeps` are kept, and of those one
   * whole-realm sweep, the last room asked from: each holds every room the
   * character can reach (48,004 from 1/1 on the shipped realm, 3.0MB,
   * measured 2026-11-03), and the Hunting card asks one from every room
   * walked into, so 512 held 1.5GB a character.
   */
  withinNow(
    from: RoomId,
    steps: number,
    state: CharacterState = this.parts.tracker.current
  ): ReadonlyMap<RoomId, number> {
    const world = this.parts.world();
    if (world === undefined) return new Map();
    const at = `${from}#${steps}`;
    const known = this.sweeps.under(world, this.parts.errands.reachKey(state)).get(at);
    if (known !== undefined) return known;
    const swept = this.within(from, steps, this.parts.errands.travellerNow(state));
    const whole = steps === Number.POSITIVE_INFINITY;
    if (whole && this.whole !== null) this.sweeps.drop(this.whole);
    const dropped = this.sweeps.keep(at, swept);
    if (whole) this.whole = at;
    else if (dropped) this.whole = null;
    return swept;
  }

  /**
   * The nearest room `want` accepts from where the character stands, over
   * exits that ask nothing, within `steps` (`Router.nearest`); null while
   * unplaced, worldless or none is that near.
   */
  nearestRoom(want: (room: RoomId) => boolean, steps: number): Route | null {
    const world = this.parts.world();
    const here = roomAddress(this.parts.tracker.current.room);
    if (world === undefined || here === null) return null;
    return world.nearest(here, (room) => want(roomId(room.map, room.room)), steps);
  }

  /**
   * The room of `ahead` nearest from where the character stands, for a walk
   * the player chose joined again (`nearestAhead`); null while unplaced,
   * worldless or none is reached.
   */
  nearestAhead(
    ahead: ReadonlyMap<RoomId, number>,
    traveller: Traveller
  ): { room: RoomId; at: number } | null {
    const world = this.parts.world();
    const here = roomAddress(this.parts.tracker.current.room);
    if (world === undefined || here === null) return null;
    return world.asking(() => nearestAhead(planRealmOf(world), here, ahead, traveller));
  }

  /** This character's fights and purse, weighed for a plan made elsewhere; null while worldless. */
  weighing(): NavigationOracle | null {
    const world = this.parts.world();
    return world === undefined ? null : this.oracle(world);
  }

  private oracle(
    world: Pick<WorldGraph, 'byId' | 'lairOf' | 'item' | 'shop' | 'priceAt'>
  ): NavigationOracle {
    const odds = this.parts.odds();
    return {
      fight: (monster, room) => fightOdds(odds, world, monster, room),
      // The purse, or a bank on record that makes up the rest (todo 02).
      affords: (item, room) => affordsWith(world, purseOf(this.parts.tracker.current), item, room)
    };
  }
}

/** Nothing said about any fight or purse: a character with no session yet. */
const UNWEIGHED: NavigationOracle = { fight: () => ({ kind: 'unread' }), affords: () => null };

/**
 * The walk between two rooms for a character with no session (`leg`): every
 * fight on it is not yet known, so a way through one is refused.
 */
export function worldLeg(
  world: NonNullable<ReturnType<NavigationParts['world']>>,
  from: RoomId,
  to: RoomId,
  traveller: Traveller = {}
): Route {
  return leg(planRealmOf(world), UNWEIGHED, from, to, traveller);
}

/**
 * The router's unpriced nearest-room search for a probe: the nearest room
 * `want` accepts over exits with no requirement, as a route; null within
 * `limit` (`Router.nearest`).
 */
export function worldNearest(
  world: Pick<WorldGraph, 'nearest'>,
  from: RoomId,
  want: (room: WorldRoom) => boolean,
  limit?: number,
  through?: (requirement: Requirement) => boolean
): Route | null {
  return world.nearest(from, want, limit, through);
}
