/**
 * The cards the route panel offers its ways on: one per way main planned that
 * walks, the way the panel opens on first, each with its steps, how many more
 * that is than the fewest, how survivable it is, what its lairs cost and what
 * it gets or crosses. Pure, so `RouteWays` only draws. See `mudengine-ui` ›
 * `parts/map.md`, *The ways are a rail of cards*.
 */
import { crossedWords, describeBlock, itemsWanted, type Route } from '@shared/world';
import type { SurvivalLevel } from '@shared/survival';
import { keptOutRooms } from './route';
import { factsOf, named, openingWay, waysOf, type StretchFacts, type Way } from './routeViews';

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
  /** The ways and places it crosses that the player keeps out of. */
  through: readonly string[];
  /** The room each way in to one of them leaves, null for the room stood in (`keptOutRooms`). */
  throughAt: ReadonlyArray<string | null>;
  /** What keeps the character off it, each as said (`Route.closed`); null on a way that walks. */
  closedBy: readonly string[] | null;
}

/**
 * The ways to choose between, the opening way first. The way through what the
 * player keeps out of and the way round it are two of them (the user,
 * 2026-12-11): the press on a card is the choice. Empty where there is one
 * way and it crosses nothing kept out of. The shorter way a gate keeps the
 * character off is the last card (Ray, 2026-12-14): pressed, it is shown and
 * says what it needs, and nothing walks it.
 */
export function wayCards(route: Route): WayCard[] {
  const opening = openingWay(route);
  const walked = waysOf(route).sort(
    (a, b) => Number(b.way === opening) - Number(a.way === opening)
  );
  const closed = route.closed;
  const ways =
    closed === undefined ? walked : [...walked, { way: 'closed' as const, route: closed }];
  if (ways.length < 2 && route.keptOut === undefined) return [];
  const fewest = Math.min(...walked.map(({ route: one }) => one.steps.length));
  return ways.map(({ way, route: one }) => {
    const spent = new Set(
      one.steps.flatMap((step) => (step.invoke === undefined ? [] : [step.invoke.name]))
    );
    const wanted = itemsWanted(one);
    const facts = factsOf(one.steps);
    return {
      way,
      route: one,
      more: Math.max(0, one.steps.length - fewest),
      facts,
      level: facts.deadly ? 'deadly' : (one.chances?.level ?? null),
      survives: one.chances?.walk ?? null,
      gets: wanted.length === 0 ? null : named(wanted),
      uses: spent.size === 0 ? null : [...spent].join(', '),
      through: crossedWords(one),
      throughAt: keptOutRooms(one.steps),
      closedBy: way === 'closed' ? (one.blocks ?? []).map(describeBlock) : null
    };
  });
}

/**
 * Why no way goes round what the plan crosses, each reason in main's words
 * and none where it gave none. Null where a way round walks, or the plan
 * crosses nothing kept out of.
 */
export function roundRefusal(route: Route): string[] | null {
  const round = route.keptOut?.round;
  if (round === undefined || waysOf(route).some(({ way }) => way === 'keptOut')) return null;
  const blocks = round.blocks ?? [];
  if (blocks.length > 0) return blocks.map(describeBlock);
  return round.reason === undefined ? [] : [round.reason];
}
