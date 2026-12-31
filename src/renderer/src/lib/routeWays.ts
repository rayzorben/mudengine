/**
 * The cards the route panel offers its ways on: one per way main planned that
 * walks, the way the panel opens on first, each with its steps, how many more
 * that is than the fewest, how survivable it is, what its lairs cost and what
 * it gets or crosses. Pure, so `RouteWays` only draws. See `mudengine-ui` ›
 * `parts/map.md`, *The ways are a rail of cards*.
 */
import { EVERY_TOWN_PHRASE } from '@shared/sysGo';
import { portalPhrasesOf } from '@shared/portals';
import { stepsExpected } from '@shared/randomLanding';
import { describeBlock, itemsWanted, type Route } from '@shared/world';
import type { SurvivalLevel } from '@shared/survival';
import { factsOf, named, spentAlong, waysOf, type StretchFacts, type Way } from './routeViews';

export interface WayCard {
  way: Way;
  route: Route;
  /** How many steps more than the card with the fewest; 0 on that one. */
  more: number;
  facts: StretchFacts;
  /**
   * How walking it reads on the character's own scale (`RouteChances.level`),
   * `deadly` where main expects a room on it to kill. Null where a fight on it
   * has not run: unknown, and never drawn as safe.
   */
  level: SurvivalLevel | null;
  /** The chance of coming through it alive, walked; null where a fight on it has not run. */
  survives: number | null;
  /** The items the way gets before or while it is walked, named; null where it gets none. */
  gets: string | null;
  /** The charged items a step of it spends instead of walking, named; null where none does. */
  uses: string | null;
  /**
   * The room portals it says (`go vortex`), so a way by the vortex is told
   * from the way round it at a glance (issue 26); null where it says none.
   */
  portals: string | null;
  /** Whether a portal on it is one the character asks about before walking (`Route.portalsToAsk`, issue 29). */
  asks: boolean;
  /** What keeps the character off it, each as said (`Route.closed`); null on a way that walks. */
  closedBy: readonly string[] | null;
}

/**
 * The ways to choose between, the opening way first and each once
 * (`waysOf`): the press on a card is the choice. Empty where there is one way. The shorter way a gate keeps the
 * character off is the last card (Ray, 2026-12-14): pressed, it is shown and
 * says what it needs, and nothing walks it.
 */
export function wayCards(route: Route): WayCard[] {
  const walked = waysOf(route);
  const closed = route.closed;
  const ways =
    closed === undefined ? walked : [...walked, { way: 'closed' as const, route: closed }];
  if (ways.length < 2) return [];
  const fewest = Math.min(...walked.map(({ route: one }) => stepsExpected(one.steps)));
  return ways.map(({ way, route: one }) => {
    const spent = spentAlong(one);
    const wanted = itemsWanted(one);
    const facts = factsOf(one.steps);
    const portals = [...portalPhrasesOf(one.steps, EVERY_TOWN_PHRASE)];
    return {
      way,
      route: one,
      more: Math.max(0, stepsExpected(one.steps) - fewest),
      facts,
      level: facts.deadly ? 'deadly' : (one.chances?.level ?? null),
      survives: one.chances?.walk ?? null,
      gets: wanted.length === 0 ? null : named(wanted),
      uses: spent.length === 0 ? null : spent.join(', '),
      portals: portals.length === 0 ? null : portals.join(', '),
      asks: (one.portalsToAsk ?? []).length > 0,
      closedBy: way === 'closed' ? (one.blocks ?? []).map(describeBlock) : null
    };
  });
}
