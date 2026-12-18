/**
 * The way around the portals a plan takes (`Route.roundPortal`): the plan's
 * search again with every portal that says one of the plan's portal phrases
 * shut, and no item landing or `sys go` town, so the walk round the vortex is
 * offered beside the vortex way. Issue 20: from Silvermere's Town Square to
 * Dreary Village the plan was 59 steps by `go vortex`, its only other way 83
 * by the other `go vortex`, and the 386-step walk, which drops down a
 * `go hole`, was never shown. See `mudengine-world` › `parts/routing.md`,
 * *The way around a portal is offered beside a plan that takes one*.
 */
import { tuning } from '../../app/tuning';
import { deadlyAlong, phraseKey, type Route } from '../../../shared/world';
import type { Traveller } from '../Router';

/** What the router answers for the search: the way found, as a route. */
export interface RoundSearch<Found> {
  /** The plan's search for this traveller; null where nothing arrives. */
  round(traveller: Traveller): Found | null;
  /** Its steps, as a route. */
  way(found: Found): Route;
}

/**
 * The way to the plan's goal that says none of the plan's portal phrases;
 * null where the plan takes no portal, nothing else arrives, or the way is
 * walled or deadly. Cost is not the test: a walk round a portal is expected
 * to be longer.
 */
export function portalRound<Found>(
  search: RoundSearch<Found>,
  plan: Route,
  traveller: Traveller
): Route | null {
  // A town's `sys go` and an item's use are portal steps too, and neither is a portal in the room.
  const towns = new Set((traveller.sysGo ?? []).map((town) => phraseKey(town.command)));
  const unsaid = new Set(
    plan.steps.flatMap((step) => {
      const said = phraseKey(step.command);
      return step.direction === 'portal' &&
        step.invoke === undefined &&
        said !== '' &&
        !towns.has(said)
        ? [said]
        : [];
    })
  );
  if (unsaid.size === 0) return null;
  const found = search.round({ ...traveller, unsaid, sysGo: undefined });
  if (found === null) return null;
  const way = search.way(found);
  return way.cost >= tuning().world.wallCost || deadlyAlong(way) ? null : way;
}
