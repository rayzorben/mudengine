/**
 * *Stop before entering* (todo 157, issue 11): a way cut in the room before
 * its destination, and every way planned on from it cut the same.
 *
 * A step through a random landing names the destination and not the room it
 * lands in (`RouteStep.scatter`), so it is never the step into the destination
 * and is kept; the way planned from the landing is cut instead. Cut there, the
 * Necromancer's way stopped on Silvermere's Bridge 1/178, where `jump west`
 * lands in the river 73 rooms short (Rayzor on OCI, 2026-12-28).
 */
import { landingRooms, type RoomId, type Route, type RouteStep } from './world';

/** Whether `step` lands at random and never in `room`, so the way on is planned from the landing. */
function landsShortOf(step: RouteStep, room: RoomId): boolean {
  return step.scatter !== undefined && !landingRooms(step.scatter.landing).includes(room);
}

/**
 * Whether `step` is a jump to `room` that can land in it, drawn on from another
 * room it lands in (`drawnOut`): the way stops before it, as undrawn.
 */
function mayLandIn(step: RouteStep, room: RoomId): boolean {
  return step.scatter?.aim?.room === room && !landsShortOf(step, room);
}

/**
 * `route` ending in the room before `room`, whichever side it comes from, with
 * the rest of the plan (its walls and hazards included) kept, so an item the
 * destination's door wants is still read off it. A way already cut comes back
 * cut in the same place.
 */
export function stopShort(route: Route, room: RoomId): Route {
  const into = route.steps.findIndex((step) => step.to === room || mayLandIn(step, room));
  const last = route.steps[into];
  if (last === undefined) return { ...route, stopsBefore: room };
  const end = landsShortOf(last, room) ? into + 1 : into;
  return { ...route, steps: route.steps.slice(0, end), stopsBefore: room };
}

/** *Stop before entering* pressed on `route`: it stops before its own last room. */
export function stoppedBefore(route: Route): Route {
  const last = route.steps.at(-1);
  return last === undefined ? route : stopShort(route, last.to);
}

/** `route`, planned on for a walk that stops before `room`; whole where the walk stops before none. */
export function stoppedAs(route: Route, room: RoomId | undefined): Route {
  return room === undefined ? route : stopShort(route, room);
}
