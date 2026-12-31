/**
 * What the route panel's three views read off a planned way: the ways main
 * planned beside the plan, the way split into legs by area, what each leg
 * holds, and the health a way is expected to cost. Pure, so the views only
 * draw. See `mudengine-ui` › `parts/map.md`, *The route panel has three views*.
 */
import { areaWord, mostOf } from '@shared/areas';
import { itemsWanted, lairsAlong, type Direction, type Route, type RouteStep } from '@shared/world';
import type { RouteView } from '@shared/config';
import { t } from './i18n';
import { gateWord } from './route';
import { tuning } from './tuning';

/** The view toggle's words, and the setting's. */
export const ROUTE_VIEW_LABEL: Record<RouteView, string> = {
  legs: t('cards.route.view.legs'),
  line: t('cards.route.view.line'),
  forecast: t('cards.route.view.forecast')
};

/** Which of the plan's routes is on screen — see `RoutePanel`'s `chosen`. */
export type Way =
  | 'plan'
  | 'round'
  | 'carrying'
  | 'viaItem'
  | 'another'
  | 'roundPortal'
  | 'direct'
  | 'keyed'
  | 'closed';

/** The route a way names, or the plan where the plan has no such way. */
export function wayRoute(route: Route, way: Way): Route {
  switch (way) {
    case 'plan':
      return route;
    case 'round':
      return route.otherWay ?? route;
    case 'carrying':
      return route.carrying ?? route;
    case 'viaItem':
      return route.viaItem ?? route;
    case 'another':
      return route.another ?? route;
    case 'roundPortal':
      return route.roundPortal ?? route;
    case 'direct':
      return route.direct ?? route;
    case 'keyed':
      return route.unlocks ?? route;
    case 'closed':
      return route.closed ?? route;
    default: {
      const never: never = way;
      return never;
    }
  }
}

/** Every way main planned, the plan first, each once, walkable or not. */
export function plannedWays(route: Route): Array<{ way: Way; route: Route }> {
  const all: Array<{ way: Way; route: Route | undefined }> = [
    { way: 'plan', route },
    { way: 'direct', route: route.direct },
    // Before the way round and the different way, so a walk they share is named for the portal it goes around.
    { way: 'roundPortal', route: route.roundPortal },
    { way: 'round', route: route.otherWay },
    { way: 'another', route: route.another },
    { way: 'carrying', route: route.carrying },
    { way: 'viaItem', route: route.viaItem },
    { way: 'keyed', route: route.unlocks },
    // The shorter way a gate keeps the character off: shown, never walked.
    { way: 'closed', route: route.closed }
  ];
  return all.flatMap(({ way, route: one }) => (one === undefined ? [] : [{ way, route: one }]));
}

/**
 * The ways a view draws: those with steps to walk, the way the panel opens on
 * first, each once. A way that walks the same rooms as one before it, or
 * differs by at most `tuning().routeSameWayRooms` rooms while fetching and
 * spending the same items and passing as many lairs, as deadly,, is left out (Ray,
 * 2026-12-16: the most direct way and the way through after fetching the item
 * were one 165-step way on two cards).
 */
export function waysOf(route: Route): Array<{ way: Way; route: Route }> {
  const opening = openingWay(route);
  const walked = plannedWays(route)
    .filter(({ route: one }) => !one.blocked && one.steps.length > 0)
    .sort((a, b) => Number(b.way === opening) - Number(a.way === opening));
  const kept: Array<{ way: Way; route: Route }> = [];
  for (const one of walked)
    if (!kept.some((earlier) => sameWay(earlier.route, one.route))) kept.push(one);
  return kept;
}

/**
 * The way `waysOf` keeps for `way`: itself, or the earlier way it was left
 * out as the same as. A pick made before the plan's other ways landed stays
 * on its card when one of them is the same way and comes first.
 */
export function keptWay(route: Route, way: Way): Way {
  // The closed way is never in `waysOf`, and never stands in for one that walks.
  if (way === 'closed') return way;
  const kept = waysOf(route);
  if (kept.some((one) => one.way === way)) return way;
  const picked = wayRoute(route, way);
  return kept.find((one) => sameWay(one.route, picked))?.way ?? way;
}

/** The charged items a way's steps spend instead of walking, by name, each once. */
export function spentAlong(route: Route): string[] {
  return [
    ...new Set(route.steps.flatMap((step) => (step.invoke === undefined ? [] : [step.invoke.name])))
  ];
}

/** Whether two ways are one to choose between (`waysOf`). */
function sameWay(a: Route, b: Route): boolean {
  const within = tuning().routeSameWayRooms;
  if (Math.abs(a.steps.length - b.steps.length) > within) return false;
  if (readsAs(a) !== readsAs(b)) return false;
  const rooms = (one: Route) => new Set(one.steps.map((step) => step.to));
  const [ofA, ofB] = [rooms(a), rooms(b)];
  let apart = 0;
  for (const room of ofA) if (!ofB.has(room)) apart += 1;
  for (const room of ofB) if (!ofA.has(room)) apart += 1;
  // Two short ways that share hardly a room are two ways, however few rooms that is.
  return apart <= within && apart < Math.min(ofA.size, ofB.size);
}

/** What a way's card says beyond its rooms: what it fetches and spends, its lairs, and how deadly it reads. */
function readsAs(route: Route): string {
  const wanted = itemsWanted(route)
    .map((item) => item.id)
    .sort((x, y) => x - y);
  const spent = spentAlong(route).sort();
  // A way a few rooms round a lair is a way to choose, so the lairs count too.
  const lairs = lairsAlong(route.steps);
  return JSON.stringify([
    wanted,
    spent,
    lairs.count,
    lairs.deadly !== null,
    route.chances?.level ?? null
  ]);
}

/** A way's name, as its card, the head's chip and a line say it: lower case, as in a sentence. */
export function wayName(way: Way): string {
  switch (way) {
    case 'plan':
      return t('cards.route.showing.plan');
    case 'round':
      return t('cards.route.showing.round');
    case 'carrying':
      return t('cards.route.showing.carrying');
    case 'viaItem':
      return t('cards.route.showing.viaItem');
    case 'another':
      return t('cards.route.showing.another');
    case 'roundPortal':
      return t('cards.route.showing.roundPortal');
    case 'direct':
      return t('cards.route.showing.direct');
    case 'keyed':
      return t('cards.route.showing.keyed');
    case 'closed':
      return t('cards.route.showing.closed');
    default: {
      const never: never = way;
      return never;
    }
  }
}

/** A stretch of a way in one area: steps `from` to `to`, both included. */
export interface RouteArea {
  name: string;
  from: number;
  to: number;
}

/**
 * The way split where the area changes, by the rooms' own names. A run of
 * fewer than `tuning().routeAreaRooms` rooms joins the leg before it (or the
 * one after, at the start), so a square or a gate between two streets does
 * not make a leg of one room. A leg is named for the word most of its rooms
 * carry. The world has no area names, so this is a reading of the room names.
 */
export function areasOf(steps: readonly RouteStep[]): RouteArea[] {
  const shortest = tuning().routeAreaRooms;
  // Runs of one word, a corner joining the run it is in.
  const runs: Array<{ word: string | null; from: number; to: number }> = [];
  steps.forEach((step, index) => {
    const word = areaWord(step.name);
    const last = runs.at(-1);
    if (last !== undefined && (word === null || last.word === null || word === last.word)) {
      last.to = index;
      if (last.word === null) last.word = word;
    } else runs.push({ word, from: index, to: index });
  });
  const legs: Array<{ from: number; to: number }> = [];
  for (const run of runs) {
    const last = legs.at(-1);
    const short = (span: { from: number; to: number }) => span.to - span.from + 1 < shortest;
    if (last !== undefined && (short(run) || short(last))) last.to = run.to;
    else legs.push({ from: run.from, to: run.to });
  }
  return legs.map(({ from, to }) => ({ name: nameOf(steps.slice(from, to + 1)), from, to }));
}

/**
 * `areasOf` with a leg ending wherever the way stops for something: `cuts`
 * are counts of steps walked, each a boundary no leg runs across.
 */
export function areasBetween(steps: readonly RouteStep[], cuts: readonly number[]): RouteArea[] {
  const inside = [...new Set(cuts)].filter((cut) => cut > 0 && cut < steps.length);
  const bounds = [0, ...inside.sort((a, b) => a - b), steps.length];
  return bounds.slice(0, -1).flatMap((from, index) =>
    areasOf(steps.slice(from, bounds[index + 1])).map((area) => ({
      ...area,
      from: area.from + from,
      to: area.to + from
    }))
  );
}

/**
 * The way a plan opens on: the most direct way where main planned one (the
 * user, 2026-12-10: the fewest moves is shown first, its items fetched where
 * they can be had, and the ways priced for danger and cost are the
 * alternatives); else the plan, or, where it is refused and the engine
 * planned its items fetched first, that way (`Route.unlocks`), so the fetch
 * is read as a step of a way and not as a refusal.
 *
 * A way or place the player keeps out of does not change that: its steps wear
 * the word, and the way round is another card (`wayCards`). It gives way only
 * to a plan that is safer or needs no item (`directStands`).
 */
export function openingWay(route: Route | null): Way {
  if (route === null) return 'plan';
  const keyed = route.blocked && walks(route.unlocks) ? route.unlocks : undefined;
  const planned = keyed ?? (walks(route) ? route : undefined);
  if (walks(route.direct) && directStands(route.direct, planned)) return 'direct';
  return keyed === undefined ? 'plan' : 'keyed';
}

/**
 * Whether two reads of one plan show the same ways first: the plan, the most
 * direct way and the way through fetched items, each a way the first read
 * carries. The read with every other way lands over the one the panel opened
 * on (`IpcApi.routeWays`), and what the reader picked on the first stays only
 * while it is still a pick on the same steps.
 */
export function sameOpening(first: Route, whole: Route): boolean {
  const walked = (route: Route | undefined): string =>
    route === undefined ? '' : route.steps.map((step) => `${step.to} ${step.command}`).join('|');
  return (
    first.blocked === whole.blocked &&
    walked(first) === walked(whole) &&
    walked(first.direct) === walked(whole.direct) &&
    // A walkable plan's way through keys is weighed by the whole read alone, and opens nothing.
    (!first.blocked || walked(first.unlocks) === walked(whole.unlocks))
  );
}

/** Every item's name, for the one sentence that names what is fetched. */
export function named(items: ReadonlyArray<{ name: string }>): string {
  return items.map((item) => item.name).join(', ');
}

/** Whether a way is there to walk. */
function walks(route: Route | undefined): route is Route {
  return route !== undefined && !route.blocked && route.steps.length > 0;
}

/**
 * Whether the most direct way is opened on over the planned one (Ray,
 * 2026-12-31). Not where more of its rooms are `deadly`, as one whose spell
 * moves the character somewhere else is too: 95 steps over Crystal Lake
 * against 102 by the road. Nor where it fetches an item and the plan, no
 * worse, needs none: the king crab's claw against running through the
 * Abandoned Temple.
 */
function directStands(direct: Route, planned: Route | undefined): boolean {
  if (planned === undefined) return true;
  const [ofDirect, ofPlan] = [deadlyRooms(direct), deadlyRooms(planned)];
  if (ofDirect !== ofPlan) return ofDirect < ofPlan;
  return !fetchesFirst(direct) || fetchesFirst(planned);
}

function deadlyRooms(route: Route): number {
  return route.steps.filter((step) => step.deadly === true).length;
}

function fetchesFirst(route: Route): boolean {
  return (route.needs?.length ?? 0) > 0;
}

/** The word most rooms of a leg carry, the first of equals. */
function nameOf(steps: readonly RouteStep[]): string {
  return mostOf(steps.map((step) => areaWord(step.name))) ?? steps[0]?.name ?? '';
}

/** What a stretch of way holds, in the figures a leg's one line states. */
export interface StretchFacts {
  /** Lairs the router weighed. */
  lairs: number;
  /**
   * Lairs with no figure for the fight (`danger`), whether main marked them
   * `lairUnweighed` or only priced the run past them: unknown, never none.
   */
  unweighed: number;
  /** The largest share of health a weighed lair on it is expected to take; null where none was. */
  worst: number | null;
  /** Whether main expects a room on it to kill (`RouteStep.deadly`). */
  deadly: boolean;
  /** Rooms whose own spell touches whoever stands in them. */
  spells: number;
  /** Each gate's word, in walking order: a door, a toll, a typed exit. */
  gates: string[];
  /** The most common direction, for *13 rooms · east*. */
  heading: Direction | null;
}

export function factsOf(steps: readonly RouteStep[]): StretchFacts {
  const lairs = lairsAlong(steps);
  const headings = new Map<Direction, number>();
  for (const step of steps)
    if (step.direction !== 'portal')
      headings.set(step.direction, (headings.get(step.direction) ?? 0) + 1);
  let heading: Direction | null = null;
  for (const [dir, count] of headings)
    if (heading === null || count > headings.get(heading)!) heading = dir;
  return {
    lairs: lairs.count,
    unweighed: steps.filter(
      (step) => step.lairUnweighed === true || (step.lair === true && step.danger === undefined)
    ).length,
    worst: lairs.worst,
    deadly: lairs.deadly !== null,
    spells: steps.filter((step) => step.hazard !== undefined).length,
    gates: steps.flatMap((step) => {
      const word = gateWord(step);
      return word === null ? [] : [word];
    }),
    heading
  };
}

/** Health after each step, as a share of the bar, and whether a rest came first. */
export interface HealthPoint {
  share: number;
  rested: boolean;
}

/**
 * The health a way is expected to leave, step by step, from a full bar: each
 * room's own spell takes its share (`RouteStep.hazard`) walking or running,
 * and walking fights each lair for its share (`RouteStep.danger`), resting to
 * full first when under `tuning().routeRestShare`. Running passes lairs with
 * combat off, so a lair costs it a chance of dying (`runDeath`) rather than
 * health, which `runDeathAlong` adds up. A lair nobody weighed has no figure
 * to take, so the line leaves it out and the view says how many there are; one
 * whose fight has not run counts a sneak that holds, as its price does.
 */
export function healthAlong(steps: readonly RouteStep[], running: boolean): HealthPoint[] {
  const restBelow = tuning().routeRestShare;
  let share = 1;
  return steps.map((step) => {
    let rested = false;
    if (step.hazard !== undefined && step.hazardKind === undefined) share -= step.hazard;
    if (!running && step.lair === true && step.danger !== undefined) {
      if (share < restBelow) {
        share = 1;
        rested = true;
      }
      share -= step.danger;
    }
    return { share, rested };
  });
}

/**
 * The chance of dying on the way, running: one less the product of surviving
 * each pass the router priced (`runDeath`), and how many lairs and rooms of
 * wanderers it passes with no figure — a fight not yet run — which the chance
 * leaves out and must be said beside it, never folded in as safe.
 */
export function runDeathAlong(steps: readonly RouteStep[]): {
  chance: number;
  unweighed: number;
  wanderers: number;
} {
  let alive = 1;
  let unweighed = 0;
  let wanderers = 0;
  for (const step of steps) {
    if (step.runDeath !== undefined) alive *= 1 - step.runDeath;
    else if (step.lair === true) unweighed += 1;
    else if (step.wanderersUnweighed === true) wanderers += 1;
  }
  return { chance: 1 - alive, unweighed, wanderers };
}
