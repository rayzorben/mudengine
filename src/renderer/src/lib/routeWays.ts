/**
 * The cards the route panel offers its ways on: one per way main planned that
 * walks, the way the panel opens on first, each with its steps, how many more
 * that is than the fewest, what its lairs cost and what it gets or crosses.
 * Pure, so `RouteWays` only draws. See `mudengine-ui` › `parts/map.md`, *The
 * ways are cards under the head*.
 */
import { crossedWords, itemsWanted, type Route } from '@shared/world';
import { factsOf, named, openingWay, waysOf, type StretchFacts, type Way } from './routeViews';

export interface WayCard {
  way: Way;
  route: Route;
  /** How many steps more than the card with the fewest; 0 on that one. */
  more: number;
  facts: StretchFacts;
  /** The items the way gets before or while it is walked, named; null where it gets none. */
  gets: string | null;
  /** The charged items a step of it spends instead of walking, named; null where none does. */
  uses: string | null;
  /** The ways and places it crosses that the player keeps out of. */
  through: readonly string[];
}

/**
 * The ways to choose between, the opening way first. The plan is left out
 * beside a kept-out choice, whose two cards own the switch between the way
 * through and the way round (todo 806). Empty where there is nothing to
 * choose: one way, and no kept-out card to come back from.
 */
export function wayCards(route: Route): WayCard[] {
  const opening = openingWay(route);
  const ways = waysOf(route)
    .filter(({ way }) => way !== 'plan' || route.keptOut === undefined)
    .sort((a, b) => Number(b.way === opening) - Number(a.way === opening));
  if (ways.length + (route.keptOut === undefined ? 0 : 1) < 2) return [];
  const fewest = Math.min(...ways.map(({ route: one }) => one.steps.length));
  return ways.map(({ way, route: one }) => {
    const spent = new Set(
      one.steps.flatMap((step) => (step.invoke === undefined ? [] : [step.invoke.name]))
    );
    const wanted = itemsWanted(one);
    return {
      way,
      route: one,
      more: one.steps.length - fewest,
      facts: factsOf(one.steps),
      gets: wanted.length === 0 ? null : named(wanted),
      uses: spent.size === 0 ? null : [...spent].join(', '),
      through: crossedWords(one)
    };
  });
}
