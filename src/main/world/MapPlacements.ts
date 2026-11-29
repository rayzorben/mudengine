/**
 * The flat placements the maps were drawn on, kept per realm world (todo
 * 130, todo 20261102-1008-02). A centre that is one of a kept placement's
 * rooms is answered on that placement, at its own position, so a step, a
 * pan or a zoom inside it places nothing again and moves no cell, as long as
 * it draws the rooms nearest the centre where a placement from the centre
 * would; otherwise the centre is placed afresh. Each placement is
 * numbered (`frame`) so a tab can say which one the cells it holds are in.
 * A world loaded afresh is a new key, so its old placements go with it.
 */
import { tuning } from '../app/tuning';
import type { MapAt } from '../../shared/mapPiece';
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
   * The placement `centre` is drawn on in `graph`: the tab's `prefer` when
   * it holds the centre, else the latest kept one that does, else a new one;
   * a kept one only while it draws the `world.mapNearRooms` rooms nearest
   * the centre as a placement from the centre does. Null for a room the
   * realm lacks.
   */
  of(graph: PlaneGraph, centre: RoomId, prefer: number | null = null): PlacedMap | null {
    const list = this.kept.get(graph) ?? [];
    const holding = list.filter((kept) => kept.where.has(centre));
    const candidates = [
      ...holding.filter((kept) => kept.frame === prefer),
      ...holding.filter((kept) => kept.frame !== prefer).reverse()
    ];
    const near = candidates.length === 0 ? null : this.place(graph, centre, nearRooms());
    const found = near === null ? undefined : candidates.find((kept) => drawsAlike(kept, near));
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

/** No more than a placement holds, or no kept one could ever draw them all. */
function nearRooms(): number {
  const { mapNearRooms, mapCells } = tuning().world;
  return Math.max(1, Math.min(mapNearRooms, mapCells));
}

/*
 * A kept placement is reused only where it draws the rooms nearest the centre
 * where a placement from the centre would. A realm is not flat: placed from
 * far away (Silvermere's Main Road from map 2), the two halves of a street can
 * be reached by different ways and land a row apart, and walking there on the
 * kept placement drew the road broken beside the character.
 */
function drawsAlike(kept: Kept, near: FlatPlacement): boolean {
  const at = kept.where.get(near.centre);
  if (at === undefined) return false;
  return near.rooms.every(({ room, gx, gy }) => {
    const there = kept.where.get(roomId(room.map, room.room));
    return there !== undefined && there.gx === at.gx + gx && there.gy === at.gy + gy;
  });
}

/** The centre is the first room placed, so a fresh placement has it at the origin. */
function placedAt(kept: Kept, centre: RoomId): PlacedMap {
  const at = kept.where.get(centre) ?? { gx: 0, gy: 0 };
  return { frame: kept.frame, placement: kept.placement, centre, at };
}
