/**
 * The fetches of the way on screen, as steps of it: each item the way wants
 * got first (`itemsWanted`), where the plan gets it (`Route.fetches`) and,
 * for a room spell, every item that would do (`RouteHazard.needs`). Which
 * are fetched is the reader's (`FetchChoices`): all of them until a switch
 * is turned off. Drawn by `RouteFetchStep`. See `mudengine-ui` ›
 * `parts/map.md`, *Getting an item is a step of the way*.
 */
import { itemsWanted, type Route, type RouteFetch, type StopperCounter } from '@shared/world';

/** An item that would do for a fetch, with the counter that sells it where main named one. */
export interface FetchChoice {
  id: number;
  name: string;
  counter?: StopperCounter;
}

export interface FetchStop {
  /** What is fetched unless the reader picks another of `choices`. */
  item: FetchChoice;
  /** The room spell it stops; null for a door's key. */
  spell: string | null;
  /** Every item that would do, `item` among them: one for a key, a spell's stoppers. */
  choices: readonly FetchChoice[];
  /** Where the plan gets `item`; null where the plan fetches nothing for it. */
  planned: RouteFetch | null;
  /** How many of the way's steps are walked before it: 0 where the plan does not say. */
  after: number;
  /** Whether the way is planned as though it were carried (`Route.needs`), so it is always fetched. */
  required: boolean;
}

/** What the reader turned off and picked instead, by a stop's own item. */
export interface FetchChoices {
  skipped: ReadonlySet<number>;
  picks: ReadonlyMap<number, number>;
}

export const FETCH_ALL: FetchChoices = { skipped: new Set(), picks: new Map() };

/** The way's fetches, in the order it reaches them. */
export function fetchStops(route: Route): FetchStop[] {
  const needed = new Set((route.needs ?? []).map((item) => item.id));
  return itemsWanted(route)
    .map((item): FetchStop => {
      const hazard = (route.hazards ?? []).find((each) =>
        each.needs.some((need) => need.id === item.id)
      );
      const planned = (route.fetches ?? []).find((fetch) => fetch.item.id === item.id) ?? null;
      const choices = hazard?.needs ?? [item];
      return {
        item: choices.find((choice) => choice.id === item.id) ?? item,
        spell: hazard?.spell ?? null,
        choices,
        planned,
        after: Math.min(planned?.after ?? 0, route.steps.length),
        required: needed.has(item.id)
      };
    })
    .sort((a, b) => a.after - b.after);
}

/** Whether a stop is fetched: always where the way needs it, else unless turned off. */
export function fetchOn(stop: FetchStop, choices: FetchChoices): boolean {
  return stop.required || !choices.skipped.has(stop.item.id);
}

/** The item a stop fetches: the reader's pick among its choices, else its own. */
export function fetchPick(stop: FetchStop, choices: FetchChoices): FetchChoice {
  const picked = choices.picks.get(stop.item.id);
  return stop.choices.find((choice) => choice.id === picked) ?? stop.item;
}

/** Every item to fetch before the walk, each once, in the way's order. */
export function fetchedItems(
  stops: readonly FetchStop[],
  choices: FetchChoices
): Array<{ id: number; name: string }> {
  const items = new Map<number, { id: number; name: string }>();
  for (const stop of stops) {
    if (!fetchOn(stop, choices)) continue;
    const { id, name } = fetchPick(stop, choices);
    items.set(id, { id, name });
  }
  return [...items.values()];
}

/** `choices` with a stop turned on or off. */
export function fetchSwitched(choices: FetchChoices, stop: FetchStop, on: boolean): FetchChoices {
  const skipped = new Set(choices.skipped);
  if (on) skipped.delete(stop.item.id);
  else skipped.add(stop.item.id);
  return { ...choices, skipped };
}

/** `choices` with another of a stop's items picked. */
export function fetchPicked(choices: FetchChoices, stop: FetchStop, item: number): FetchChoices {
  return { ...choices, picks: new Map(choices.picks).set(stop.item.id, item) };
}
