/**
 * The ganghouse report as the sort writes it (`HouseSort`'s `SortReport`):
 * the rooms' names, cells and joining exits off the world file when a sort
 * starts, then each room's floor as the sort leaves it, into the character's
 * record. The cells are the map's own (`placeFlat` from the room past the
 * door), so the report and the map card agree on where a room sits.
 * See `mudengine-automation` › `parts/gear.md` › *Sorting the ganghouse*.
 */
import type { SortReport } from '../automation/HouseSort';
import type { HouseReportSink } from '../../shared/belongings';
import { reportFor, withRoomSeen, type ReportRoomPlan } from '../../shared/houseReport';
import { roomId, type RoomId } from '../../shared/world';
import { placeFlat } from '../world/flatPlacement';
import type { PlaneGraph } from '../world/planeSteps';
import { roomNameOf } from './roomName';

export interface HouseReportParts {
  world(): PlaneGraph | undefined;
  record(): HouseReportSink;
}

/** Each room of the house as the world file places and joins it. */
function planned(world: PlaneGraph | undefined, rooms: readonly RoomId[]): ReportRoomPlan[] {
  const [first] = rooms;
  const inHouse = new Set(rooms);
  const cells = new Map<RoomId, { x: number; y: number }>();
  const flat = world === undefined || first === undefined ? null : placeFlat(world, first);
  for (const { room, gx, gy } of flat?.rooms ?? []) {
    const id = roomId(room.map, room.room);
    if (inHouse.has(id)) cells.set(id, { x: gx, y: gy });
  }
  return rooms.map((room) => ({
    room,
    name: roomNameOf(world, room),
    place: cells.get(room) ?? null,
    ways: (world?.byId(room)?.exits ?? [])
      .filter((exit) => inHouse.has(roomId(exit.map, exit.room)))
      .map((exit) => exit.direction)
  }));
}

export function houseReportWriter(
  parts: HouseReportParts,
  now: () => number = () => Date.now()
): SortReport {
  return {
    begin: (plan) => {
      const record = parts.record();
      const rooms = planned(parts.world(), plan.rooms);
      const before = record.recallHouseReport();
      record.rememberHouseReport(reportFor(before, plan.house, plan.layout, rooms, now()));
    },
    seen: (room, items) => {
      const record = parts.record();
      const report = record.recallHouseReport();
      if (report !== null) record.rememberHouseReport(withRoomSeen(report, room, items, now()));
    }
  };
}
