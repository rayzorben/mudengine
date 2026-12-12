/**
 * The flat placements the maps were drawn on, kept per realm world (todo
 * 130, todo 20261102-1008-02). A centre that is one of a kept placement's
 * rooms is answered on that placement, at its own position, so a step, a
 * pan or a zoom inside it places nothing again and moves no cell, as long as
 * it draws the rooms nearest the centre where a placement from the centre
 * would, checked over as many rooms as the asked window holds; otherwise the
 * centre is placed afresh. Each placement is
 * numbered (`frame`) so a tab can say which one the cells it holds are in.
 * A world loaded afresh is a new key, so its old placements go with it.
 */
import { tuning } from '../app/tuning';
import { inWindow, type MapWindow } from '../../shared/map';
import { shiftWindow, type MapAsk, type MapAt } from '../../shared/mapPiece';
import { roomId, type RoomId } from '../../shared/world';
import { placeFlat, type FlatPlacement } from './flatPlacement';
import type { PlaneGraph } from './planeSteps';

/** A kept placement, numbered, with where the asked centre sits in it. */
export interface PlacedMap {
  readonly frame: number;
  readonly placement: FlatPlacement;
  /** The room asked about, and where it sits in the placement. */
  readonly centre: RoomId;
  readonly at: MapAt;
}

interface Kept {
  readonly frame: number;
  readonly placement: FlatPlacement;
  readonly where: ReadonlyMap<RoomId, MapAt>;
}

export class MapPlacements {
  private readonly kept = new WeakMap<PlaneGraph, Kept[]>();
  /*
   * Numbered from the clock at start, so a tab that outlives a restart never
   * names a frame of the old process that the new one has also numbered.
   */
  private next = Date.now();

  constructor(private readonly place: typeof placeFlat = placeFlat) {}

  /**
   * The placement `centre` is drawn on in `graph`: the one the ask says its
   * tab holds when that holds the centre, else the latest kept one that
   * does, else a new one; a kept one only while it draws the rooms nearest
   * the centre as a placement from the centre does, as many of them as it
   * has inside the asked window (`nearRooms`). With no ask, the fewest are
   * checked. Null for a room the realm lacks.
   */
  of(graph: PlaneGraph, centre: RoomId, ask: MapAsk | null = null): PlacedMap | null {
    const prefer = ask?.held?.frame ?? null;
    const shown = ask?.window ?? null;
    const list = this.kept.get(graph) ?? [];
    const holding = list.filter((kept) => kept.where.has(centre));
    const candidates = [
      ...holding.filter((kept) => kept.frame === prefer),
      ...holding.filter((kept) => kept.frame !== prefer).reverse()
    ];
    const checked = candidates.map((kept) => nearRooms(roomsShown(kept, centre, shown)));
    // One placement, as far as the widest check: a shorter check reads its first rooms.
    const near = candidates.length === 0 ? null : this.place(graph, centre, Math.max(...checked));
    const found =
      near === null
        ? undefined
        : candidates.find((kept, index) => drawsAlike(kept, near, checked[index]!));
    if (found !== undefined) {
      // Most recently used last, so the limit drops the one unused longest.
      this.kept.set(graph, [...list.filter((kept) => kept !== found), found]);
      return placedAt(found, centre);
    }
    const placement = this.place(graph, centre);
    if (placement === null) return null;
    const where = new Map<RoomId, MapAt>();
    for (const { room, gx, gy } of placement.rooms) {
      where.set(roomId(room.map, room.room), { gx, gy });
    }
    const made: Kept = { frame: this.next, placement, where };
    this.next += 1;
    this.kept.set(graph, [...list, made].slice(-Math.max(1, tuning().world.mapPlacementsKept)));
    return placedAt(made, centre);
  }
}

/** How many of a kept placement's rooms sit inside `shown`, a window in cells from `centre`. */
function roomsShown(kept: Kept, centre: RoomId, shown: MapWindow | null): number {
  const at = kept.where.get(centre);
  if (shown === null || at === undefined) return 0;
  const window = shiftWindow(shown, at);
  let count = 0;
  for (const { gx, gy } of kept.placement.rooms) if (inWindow(window, gx, gy)) count += 1;
  return count;
}

/**
 * How many of the nearest rooms a kept placement is checked over: the rooms
 * it has in the asked window, since a break anywhere among them is on the
 * card, between `world.mapNearRooms` and `world.mapNearRoomsMost`. No more
 * than a placement holds, or no kept one could ever draw them all.
 */
function nearRooms(shown: number): number {
  const { mapNearRooms, mapNearRoomsMost, mapCells } = tuning().world;
  const most = Math.max(mapNearRooms, mapNearRoomsMost);
  return Math.max(1, Math.min(Math.max(shown, mapNearRooms), most, mapCells));
}

/*
 * A kept placement is reused only where it draws the `rooms` rooms nearest
 * the centre where a placement from the centre would. A realm is not flat:
 * placed from far away (Silvermere's Main Road from map 2), the two halves of
 * a street can be reached by different ways and land a row apart, and walking
 * there on the kept placement drew the road broken beside the character.
 */
function drawsAlike(kept: Kept, near: FlatPlacement, rooms: number): boolean {
  const at = kept.where.get(near.centre);
  if (at === undefined) return false;
  return near.rooms.slice(0, rooms).every(({ room, gx, gy }) => {
    const there = kept.where.get(roomId(room.map, room.room));
    return there !== undefined && there.gx === at.gx + gx && there.gy === at.gy + gy;
  });
}

/** The centre is the first room placed, so a fresh placement has it at the origin. */
function placedAt(kept: Kept, centre: RoomId): PlacedMap {
  const at = kept.where.get(centre) ?? { gx: 0, gy: 0 };
  return { frame: kept.frame, placement: kept.placement, centre, at };
}
