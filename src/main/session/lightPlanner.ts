/**
 * What buying a light before the dark (`LightAhead`, todo 11) is handed: the
 * realm's lights, the counters ranked by distance as the item trip ranks them,
 * one lap's steps as its legs are planned, and the item trip that buys. Out
 * of `SessionManager`'s constructor whole, so the session
 * composes it in one call.
 */
import type { ItemErrand } from '../automation/ItemErrand';
import type { LightPlanner } from '../automation/LightAhead';
import type { LoopRunner } from '../automation/LoopRunner';
import type { Supplies } from '../automation/Supplies';
import type { CharacterTracker } from '../parse/CharacterTracker';
import { castLights, type CastLightWorld } from '../world/castLights';
import type { WorldGraph } from '../world/WorldGraph';
import { realmLights } from '../../shared/lightPlan';
import { lapLegs, splitStop } from '../../shared/loops';
import { roomAddress, type RouteStep } from '../../shared/world';
import type { Errands } from './Errands';

/** The modules, read when a walk asks: several are built after it. */
export interface LightPlannerModules {
  tracker: Pick<CharacterTracker, 'current' | 'pendingMoves'>;
  errands: Pick<Errands, 'travellerNow' | 'lapLegWithin' | 'stopRoom'>;
  itemErrand: Pick<ItemErrand, 'collect' | 'running'>;
  loops: Pick<LoopRunner, 'place'>;
  supplies: Pick<Supplies, 'current'>;
  world: (Pick<WorldGraph, 'itemsWhere' | 'stockingPlaces'> & CastLightWorld) | undefined;
}

export function lightPlanner(modules: () => LightPlannerModules): LightPlanner {
  return {
    lights: () => realmLights(modules().world?.itemsWhere((item) => item.kind === 'light') ?? []),
    castLights: () => castLights(modules().world),
    counters: (items) => {
      const { world, tracker, errands } = modules();
      const state = tracker.current;
      const here = roomAddress(state.room);
      if (world === undefined || here === null) return [];
      // The traveller the item trip prices its counters with (`Errands.itemSources`).
      return world.stockingPlaces(items, here, null, errands.travellerNow(state));
    },
    lapSteps: (loop) => {
      const { errands } = modules();
      const rooms = loop.stops.map((stop) => errands.stopRoom(splitStop(stop)));
      // One lap in the order the runner walks it (`lapLegs`). A stop or a leg
      // that will not plan is the lap's own to report as it walks.
      return lapLegs(loop).flatMap(([at, next]): RouteStep[] => {
        const from = rooms[at] ?? null;
        const to = rooms[next] ?? null;
        if (from === null || to === null || from === to) return [];
        // The leg a loop's start kept (`LapStartPlan`), else planned here.
        const route = errands.lapLegWithin(from, to, Number.POSITIVE_INFINITY);
        return route === null || 'ask' in route || route.blocked ? [] : route.steps;
      });
    },
    collect: (items) => {
      const { itemErrand, tracker } = modules();
      return itemErrand.collect(items, null, tracker.current);
    },
    collecting: () => modules().itemErrand.running,
    shopping: () => modules().supplies.current !== null,
    moveInFlight: () => modules().tracker.pendingMoves > 0,
    lap: () => {
      const place = modules().loops.place;
      return place?.running === true ? place.loop : null;
    }
  };
}
