/**
 * The way around the portals a way goes through (`Route.roundPortal`): the
 * same trip planned again with them shut and no item landing or `sys go`
 * town, so the walk round the vortex is offered beside the vortex way (issue
 * 20), its keys and items fetched first where the pack lacks them (issue 29).
 * The way carries what it shuts (`Route.portalsShut`), and every walk made for
 * it, to an item it fetches or back onto it, is planned with that shut. See
 * `mudengine-world` › `parts/routing.md`, *The way around a portal is offered
 * beside a plan that takes one*.
 */
import { townPhrases } from '../../../shared/sysGo';
import { portalsShutBy } from '../../../shared/portals';
import type { PortalsShut } from '../../../shared/portalsShut';
import { deadlyAlong, type Route } from '../../../shared/world';
import type { Traveller } from '../Router';
import { withoutTowns } from './sysGoWays';

/** `traveller` with those portals shut to it, and no `sys go` town. */
export function shutPortals(traveller: Traveller, shut: PortalsShut): Traveller {
  const walker = withoutTowns(traveller);
  switch (shut.kind) {
    case 'vortex':
      return { ...walker, noVortex: true };
    case 'phrases':
      return { ...walker, unsaid: new Set(shut.phrases) };
    default: {
      const never: never = shut;
      return never;
    }
  }
}

/**
 * The way around the portals `shown` goes through, `plan` planning the trip
 * for a traveller (null where it cannot be walked); null where `shown` takes
 * no portal, nothing else arrives, or the way is deadly, spends an item or
 * ends at the dice. Length is not the test: a walk round a portal is expected
 * to be longer.
 */
export function portalRound(
  plan: (traveller: Traveller) => Route | null,
  shown: Route,
  traveller: Traveller,
  startName: string
): Route | null {
  const shut = portalsShutBy(shown.steps, townPhrases(traveller.sysGo ?? []), startName);
  if (shut === null) return null;
  const way = plan(shutPortals(traveller, shut));
  if (way === null || deadlyAlong(way)) return null;
  const chanced = way.steps.some(
    (step) => step.invoke !== undefined || step.requirement?.spellEffect === 'scatters'
  );
  return chanced ? null : { ...way, portalsShut: shut };
}
