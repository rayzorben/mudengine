/**
 * The room next door a hunt steps out to and back from, where the dropper is
 * the room's own resident (`Rooms.NPC`).
 *
 * The floating key in the Great Pyramid (12/2005) is the room's resident and
 * drops the golden lion key, which can be gone before it is picked up. A
 * player then steps back a room, walks in again and kills the key again,
 * sometimes several times (the user, 2026-12-12). Standing in the room brings
 * nothing back, so a hunt for a resident's drop walks out and in.
 * `mudengine-automation` › *A route that needs an item goes and gets it*.
 */
import type { NextDoor, RoomId, Route } from '../../../shared/world';
import type { WorldGraph } from '../WorldGraph';

export interface StepOutParts {
  world: Pick<WorldGraph, 'byId' | 'residentEntities' | 'withinSteps'> | undefined;
  /** A lap's leg between two rooms, or why there is none (`Errands.routeBetween`). */
  leg(from: RoomId, to: RoomId): Route | string;
}

/**
 * The cheapest room one move from `room` that a lap can step to and straight
 * back from, where `mob` is `room`'s resident; null where it is not, or where
 * no such room is next door.
 */
export function stepOutOf(parts: StepOutParts, room: RoomId, mob: string): NextDoor | null {
  const world = parts.world;
  const camp = world?.byId(room);
  if (world === undefined || camp === undefined) return null;
  if (!world.residentEntities(camp).some((resident) => resident.name === mob)) return null;
  let best: { id: RoomId; way: string; cost: number } | null = null;
  for (const next of world.withinSteps(room, 1).keys()) {
    if (next === room) continue;
    const out = oneStep(parts.leg(room, next));
    const back = oneStep(parts.leg(next, room));
    if (out === null || back === null) continue;
    const cost = out.cost + back.cost;
    if (best === null || cost < best.cost) best = { id: next, way: out.way, cost };
  }
  if (best === null) return null;
  return { id: best.id, name: world.byId(best.id)?.name ?? best.id, way: best.way };
}

/** A walkable leg of a single move, with that move: one door away, not round the floor. */
function oneStep(leg: Route | string): { cost: number; way: string } | null {
  if (typeof leg === 'string' || leg.blocked || leg.steps.length !== 1) return null;
  const step = leg.steps[0];
  return step === undefined ? null : { cost: leg.cost, way: step.command };
}
