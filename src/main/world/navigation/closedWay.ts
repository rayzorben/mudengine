/**
 * The shorter way a gate keeps a traveller off (`Route.closed`): the fewest
 * moves with who the traveller is left unread, so a gate on level, class,
 * race, alignment or a counter is priced as passable where the gates-open
 * search walls it, kept where a gate on it wants something no fetch answers.
 * See `mudengine-world` › `parts/routing.md`, *The shorter way a gate keeps
 * the character off is offered, never walked*.
 */
import { tuning } from '../../app/tuning';
import { blockItem, describeBlock, type Route, type RouteBlock } from '../../../shared/world';
import type { Traveller } from '../Router';

/** What the router answers for one leg: a bounded search, and the gates and way along what it found. */
export interface GatedSearch<Found> {
  /** The fewest moves for this traveller, fewer than `under`; null where none is. */
  fewest(traveller: Traveller, under: number): Found | null;
  /** The gates along it, named for the traveller as it is. */
  blocks(found: Found): RouteBlock[];
  /** Its steps, as a route. */
  way(found: Found): Route;
}

/**
 * The way a gate keeps `traveller` off, at least `alternativeMinSteps` moves
 * under `shortest` (the moves of the plan or its most direct way); null where
 * there is none, or its every gate is an item somebody can fetch.
 */
export function closedWay<Found>(
  search: GatedSearch<Found>,
  traveller: Traveller,
  shortest: number
): Route | null {
  const under = shortest - tuning().world.alternativeMinSteps + 1;
  if (under < 2) return null;
  const unread: Traveller = {
    ...traveller,
    level: null,
    // The members' levels are unread too, or a member below the gate walls the way it names.
    walkers: [],
    classId: null,
    raceId: null,
    alignment: null,
    counters: null,
    preferred: undefined,
    countsMoves: true
  };
  const found = search.fewest(unread, under);
  if (found === null) return null;
  const blocks = search.blocks(found);
  if (!blocks.some((block) => blockItem(block) === null)) return null;
  return {
    ...search.way(found),
    blocked: true,
    reason: blocks.map(describeBlock).join('; '),
    blocks
  };
}
