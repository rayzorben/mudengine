/**
 * What the navigation engine reads of the realm (`PlanRealm`), built from the
 * world's own answers: one builder for every caller that plans.
 */
import {
  roomId,
  type BuyingPlace,
  type RoomId,
  type Route,
  type RouteStep,
  type StopperCounter
} from '../../../shared/world';
import type { RouteOptions, Traveller } from '../Router';
import type { PlanRealm, StopperPlace } from './plan';
import type { ItemSource } from './sources';
import { standing, type StandingRealm } from './standing';
import { roomsEntered } from './stoppers';

/** The world's answers the engine reads. */
export interface PlanWorld extends StandingRealm {
  route(from: RoomId, to: RoomId, traveller: Traveller, options?: RouteOptions): Route;
  asking<T>(run: () => T): T;
  sweepTo(
    from: RoomId,
    rooms: ReadonlySet<RoomId>,
    traveller: Traveller
  ): ReadonlyMap<RoomId, { cost: number }>;
  itemSources(item: number): readonly ItemSource[];
  namedExitItems(): readonly number[];
  item(id: number): { name: string } | undefined;
  /** Every item that takes something off a room spell at this level (`Catalogue.stoppersOf`), in the realm's order. */
  stoppersOf(
    spell: number,
    level?: number | null
  ): ReadonlyArray<{ id: number; name: string; uses?: number }>;
  /** The counters selling any of `items`, least off the way from `from` to `to` first. */
  stockingPlaces(
    items: readonly number[],
    from: RoomId,
    to: RoomId | null,
    traveller: Traveller
  ): Array<BuyingPlace & { item: number }>;
}

type Stocking = PlanWorld['stockingPlaces'];

/** The way a stopper is bought for, as `roomsEntered` reads it. */
type WaySteps = ReadonlyArray<Pick<RouteStep, 'from' | 'to' | 'scatter'>>;

/**
 * `stockingPlaces`, each answer kept for the traveller it was asked for: one
 * leg asks the same counters for the plan, the refusal and the panel's
 * hazards, a pair of sweeps of the realm each (two or three asks were 3.5 s
 * of a 6.4 s leg across the Albion on the hosted client, 2026-12-11). A
 * traveller is the character as it stands, made again for each plan.
 */
function keptStocking(world: PlanWorld): Stocking {
  const kept = new WeakMap<Traveller, Map<string, ReturnType<Stocking>>>();
  return (items, from, to, traveller) => {
    const asked = kept.get(traveller) ?? new Map<string, ReturnType<Stocking>>();
    kept.set(traveller, asked);
    const key = `${items.join(',')}|${from}|${to ?? ''}`;
    const places = asked.get(key) ?? world.stockingPlaces(items, from, to, traveller);
    asked.set(key, places);
    return places;
  };
}

export function planRealmOf(world: PlanWorld): PlanRealm {
  const stocking = keptStocking(world);
  return {
    route: (from, to, traveller, options) => world.route(from, to, traveller, options),
    asking: (run) => world.asking(run),
    fewest: (from, to, traveller, under = Infinity) => {
      const way = world.route(from, to, traveller, { fewest: under });
      return way.blocked || way.steps.length === 0 ? null : way;
    },
    sweep: (from, rooms, traveller) => world.sweepTo(from, rooms, traveller),
    sources: (item) => world.itemSources(item),
    standing: (room) => standing(world, room),
    roomName: (room) => world.byId(room)?.name ?? room,
    keysNamed: () => world.namedExitItems(),
    itemName: (item) => world.item(item)?.name.trim() || undefined,
    stopperPlace: (spell, from, steps, traveller) =>
      stopperPlace(world, stocking, spell, from, steps, traveller),
    stopperCounters: (spell, from, steps, traveller) =>
      stopperCounters(world, stocking, spell, from, steps, traveller)
  };
}

/**
 * Every counter selling a stopper of `spell`, least off the way to the first
 * room casting it first: one pair of sweeps for them all (`stockingPlaces`).
 */
function stopperShelves(
  world: PlanWorld,
  stocking: Stocking,
  spell: number,
  from: RoomId,
  steps: WaySteps,
  traveller: Traveller
): Array<BuyingPlace & { item: number }> {
  const spellOf = (room: RoomId): number | undefined => world.byId(room)?.spell;
  const casting = steps.find((step) =>
    roomsEntered([step], spellOf).some((room) => spellOf(room) === spell)
  );
  // A draw into the spell is met where it is taken from: past it there is no walking back.
  const met = casting?.scatter === undefined ? casting?.to : casting.from;
  const to = met ?? steps.at(-1)?.to ?? from;
  return stocking(
    world.stoppersOf(spell, traveller.level).map((item) => item.id),
    from,
    to,
    traveller
  );
}

/** Each stopper of `spell` a counter sells, with the counter least off the way (`stopperShelves`). */
function stopperCounters(
  world: PlanWorld,
  stocking: Stocking,
  spell: number,
  from: RoomId,
  steps: WaySteps,
  traveller: Traveller
): Map<number, StopperCounter> {
  const counters = new Map<number, StopperCounter>();
  for (const place of stopperShelves(world, stocking, spell, from, steps, traveller)) {
    if (counters.has(place.item)) continue;
    counters.set(place.item, { shop: place.shop, roomName: place.roomName, moves: place.moves });
  }
  return counters;
}

/**
 * Which stopper a way buys for a room spell, and where (todo 20261021-1200-01,
 * the quest planner's `supplyFor` before it): of every item the realm says
 * stops the spell, the one whose counter is least off the way to the first
 * room casting it (`stockingPlaces`, the petrol-station price), since a
 * counter the way passes beyond the water prices at nothing and is no use in
 * it. Null where no counter stocks any of them.
 */
function stopperPlace(
  world: PlanWorld,
  stocking: Stocking,
  spell: number,
  from: RoomId,
  steps: WaySteps,
  traveller: Traveller
): StopperPlace | null {
  const stoppers = world.stoppersOf(spell, traveller.level);
  const place = stopperShelves(world, stocking, spell, from, steps, traveller)[0];
  const item = place === undefined ? undefined : stoppers.find((each) => each.id === place.item);
  if (place === undefined || item === undefined) return null;
  return {
    item: { id: item.id, name: item.name, spent: item.uses !== undefined && item.uses > 0 },
    room: roomId(place.map, place.room),
    shop: place.shop,
    detour: place.detour
  };
}
