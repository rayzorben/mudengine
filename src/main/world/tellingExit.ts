/**
 * The one step that tells an unplaced room's candidates apart, for a realm
 * with no locate word (`session/PlacingStep.ts`). Soul, 2026-11-27: `go
 * portal` put him in 9/1303 or 9/1316, both `Caves of Chaos` with `n, se,
 * sw`; north of them are 9/1302 (`e, s, w`) and 9/1315 (five exits), so `n`
 * places him. `mudengine-automation` › `parts/loops.md` › *A lost loop asks
 * where it is*.
 */
import {
  DIRECTIONS,
  roomNameKey,
  type Direction,
  type RoomId,
  type WorldRoom
} from '../../shared/world';
import { alwaysPrinted, fitsExits, walkedExit, type ResolveGraph } from './resolve';

/**
 * A plain exit every candidate has, whose rooms beyond fall into the most
 * groups the next room block can tell apart by name and printed exits. Of
 * two that split as well, the one leading into fewer lairs. Null when no
 * exit separates any two, or fewer than two candidates are known.
 */
export function tellingExit(
  graph: Pick<ResolveGraph, 'byId' | 'get'>,
  candidates: readonly RoomId[]
): Direction | null {
  const rooms = candidates.flatMap((id) => graph.byId(id) ?? []);
  // A candidate the realm lacks could lack the exit chosen.
  if (rooms.length < 2 || rooms.length < candidates.length) return null;
  let best: { direction: Direction; groups: number; lairs: number } | null = null;
  for (const direction of DIRECTIONS) {
    const beyond = rooms.flatMap((room) => {
      const exit = walkedExit(room, direction);
      // A door, a gate or a cast can refuse or move the character elsewhere.
      const next = exit && exit.requirement === null ? graph.get(exit.map, exit.room) : undefined;
      return next ?? [];
    });
    if (beyond.length < rooms.length) continue;
    const groups = groupsOf(beyond);
    const lairs = beyond.filter((room) => room.lair !== undefined).length;
    const better =
      best === null || groups > best.groups || (groups === best.groups && lairs < best.lairs);
    if (groups > 1 && better) best = { direction, groups, lairs };
  }
  return best?.direction ?? null;
}

/** How many sets of rooms the next block tells apart: one per room no earlier set's block fits. */
function groupsOf(rooms: readonly WorldRoom[]): number {
  const firsts: WorldRoom[] = [];
  for (const room of rooms) if (!firsts.some((first) => confusable(first, room))) firsts.push(room);
  return firsts.length;
}

/** Whether the block one room prints could be read as the other's. */
function confusable(a: WorldRoom, b: WorldRoom): boolean {
  return (
    roomNameKey(a.name) === roomNameKey(b.name) &&
    (fitsExits(alwaysPrinted(a), b) || fitsExits(alwaysPrinted(b), a))
  );
}
