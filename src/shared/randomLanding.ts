/**
 * A way that ends in a random landing (`RouteStep.scatter`), drawn out for a
 * reader and cut back to be walked. The walked way stops at the jump, whose
 * `to` is the destination, since the way on is planned from wherever it
 * lands. Shown like that, the Bridge's `jump west` read as 29 steps straight
 * into the Crimson Tunnel, the Silver River and 152 moves left to a line at
 * the foot (Ray, 2026-12-31).
 */
import {
  asRoute,
  landingRooms,
  type RoomId,
  type Route,
  type RouteHazard,
  type RouteScatter,
  type RouteStep
} from './world';

/** The room a random landing is drawn at: the middle one of those it can land in. */
export function drawnLanding(step: Pick<RouteStep, 'scatter'>): RoomId | null {
  if (step.scatter === undefined) return null;
  const rooms = landingRooms(step.scatter.landing);
  return rooms[Math.floor(rooms.length / 2)] ?? null;
}

/** `way` with its jump into `landing` and the walk `on` from there to where it was going. */
export function drawnOut(way: Route, landing: { room: RoomId; name: string }, on: Route): Route {
  const jump = way.steps.at(-1);
  if (jump?.scatter === undefined) return way;
  const aim = { room: jump.to, name: jump.name };
  const lands: RouteStep = {
    ...jump,
    to: landing.room,
    name: landing.name,
    scatter: { ...jump.scatter, aim }
  };
  const hazards = joined(way.hazards ?? [], on.hazards ?? []);
  return {
    ...way,
    steps: [...way.steps.slice(0, -1), lands, ...on.steps],
    ...(hazards.length === 0 ? {} : { hazards })
  };
}

/** Two stretches' room spells, one met on both counted once with the rooms of both. */
function joined(before: readonly RouteHazard[], after: readonly RouteHazard[]): RouteHazard[] {
  return [
    ...before.map((hazard) => {
      const more = after.find(({ id }) => id === hazard.id);
      if (more === undefined) return hazard;
      // Fetched for where either stretch wants it: a `brief` one names nothing.
      const wanting = hazard.brief === true ? more : hazard;
      return { ...wanting, first: hazard.first, rooms: hazard.rooms + more.rooms };
    }),
    ...after.filter(({ id }) => !before.some((hazard) => hazard.id === id))
  ];
}

/**
 * A way drawn out, cut back to the jump and going where its last step goes: the
 * destination, or the room past the landing a *Walk here* names. One that stops
 * before its destination keeps the destination, which its walk on is cut short
 * of (`stopShort`). Any other way is itself.
 */
export function cutAtLanding(route: Route): Route {
  const at = route.steps.findIndex((step) => step.scatter?.aim !== undefined);
  const jump = route.steps[at];
  const last = route.steps.at(-1);
  if (jump?.scatter?.aim === undefined || last === undefined) return route;
  const { aim, ...drawn } = jump.scatter;
  const end = route.stopsBefore === aim.room ? aim : { room: last.to, name: last.name };
  // The moves past the landing are to the destination; to a nearer room, those drawn.
  const moves = end.room === aim.room ? drawn.moves : route.steps.length - at - 1;
  const scatter = { ...drawn, moves };
  return {
    ...route,
    steps: [...route.steps.slice(0, at), { ...jump, to: end.room, name: end.name, scatter }]
  };
}

/** A route a window or a peer pressed, proven (`asRoute`) and cut back to be walked; null where it is none. */
export function asPressedRoute(value: unknown): Route | null {
  const route = asRoute(value);
  return route === null ? null : cutAtLanding(route);
}

/** Steps being walked, a random landing at the end drawn into a room it lands in rather than the destination. */
export function landingDrawn(steps: readonly RouteStep[]): RouteStep[] {
  return steps.map((step) => {
    const landing = drawnLanding(step);
    return landing === null || step.scatter?.aim !== undefined ? step : { ...step, to: landing };
  });
}

/** How many steps a walk is expected to take, the way on from a random landing included. */
export function stepsExpected(steps: readonly RouteStep[]): number {
  return steps.length + Math.round(steps.at(-1)?.scatter?.moves ?? 0);
}

/** The random landing on a way, and the steps after it: those drawn, else as many as are expected. */
export function randomLandingOn(
  steps: readonly RouteStep[]
): { scatter: RouteScatter; after: number } | null {
  const at = steps.findIndex((step) => step.scatter !== undefined);
  const scatter = steps[at]?.scatter;
  return scatter === undefined ? null : { scatter, after: stepsExpected(steps) - at - 1 };
}
