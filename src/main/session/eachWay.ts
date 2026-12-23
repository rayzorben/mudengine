/**
 * The ways a planned route carries for the panel (the plan and each
 * alternative on it), and laying a reading on every one of them: the chances
 * (`routeChances`) and the portals asked about (`portalAsk`).
 */
import type { Route } from '../../shared/world';

/** Every field of a route that is itself a way the panel can show. */
type Alternative = {
  [K in keyof Route]-?: NonNullable<Route[K]> extends Route ? K : never;
}[keyof Route];

/** Each of them, held by the compiler: a way added to `Route` must be named here. */
const ALTERNATIVES: Record<Alternative, true> = {
  otherWay: true,
  carrying: true,
  viaItem: true,
  another: true,
  roundPortal: true,
  direct: true,
  unlocks: true,
  withoutStopper: true,
  closed: true
};

/** The route and every alternative it carries, each as `lay` reads it. */
export function onEachWay(route: Route, lay: (way: Route) => Route): Route {
  const laid = lay(route);
  for (const key of Object.keys(ALTERNATIVES) as Alternative[]) {
    const way = route[key];
    if (way !== undefined) laid[key] = onEachWay(way, lay);
  }
  return laid;
}
