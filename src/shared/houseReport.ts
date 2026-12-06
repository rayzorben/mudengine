/**
 * The ganghouse as its last sort read it: where each storage room sits, what
 * it is for, and what lay in it, open or found by the room's search. Written
 * as the sort finishes each room and kept in the character's record, so the
 * Automations card can draw it after the sort and in a later session. A room
 * the sort has not stood in since keeps what it held before. See
 * `mudengine-automation` › `parts/gear.md` › *Sorting the ganghouse*.
 */
import { SORT_CATEGORIES, type HouseLayout, type SortCategory } from './houseSort';
import { isCount, isRecord } from './values';
import { DIRECTIONS, type Direction, type RoomId } from './world';

/** One kind of item lying in a room. */
export interface ReportItem {
  name: string;
  count: number;
  /** Only the room's search showed it. */
  hidden: boolean;
  /** The room its kind is kept in, where that is another; null where it is in place or fixed. */
  belongs: RoomId | null;
  /** No one row of the realm answers to the name, so nothing says what it is. */
  unknown: boolean;
}

/** A room's cell on the map: cells east and south of the room past the door. */
export interface ReportPlace {
  x: number;
  y: number;
}

export interface ReportRoom {
  room: RoomId;
  name: string;
  /** Every kind kept here, the room's own first; empty for a room that keeps nothing. */
  holds: SortCategory[];
  /** Null where the map could not give it a cell: reached only up or down, or the cell was taken. */
  place: ReportPlace | null;
  /** The exits that lead to another room of the house, for the lines between tiles. */
  ways: Direction[];
  /** When the sort last finished here; null before it has. */
  seenAt: number | null;
  items: ReportItem[];
}

export interface HouseReport {
  /** The house's number on its keys. */
  house: number;
  /** When a sort last wrote to it. */
  at: number;
  /** In walking order, the room past the door first. */
  rooms: ReportRoom[];
}

/** A room as a starting sort knows it, before it has stood there. */
export type ReportRoomPlan = Pick<ReportRoom, 'room' | 'name' | 'place' | 'ways'>;

/** What each room holds by the layout, a room keeping nothing with none. */
export function holdsOf(layout: HouseLayout, room: RoomId): SortCategory[] {
  return layout.pins.find((pin) => pin.room === room)?.holds ?? [];
}

/**
 * The report a sort starts from: the rooms as planned now, each keeping what
 * the last report of the same house listed there.
 */
export function reportFor(
  previous: HouseReport | null,
  house: number,
  layout: HouseLayout,
  rooms: readonly ReportRoomPlan[],
  at: number
): HouseReport {
  const kept = previous?.house === house ? previous.rooms : [];
  return {
    house,
    at,
    rooms: rooms.map((planned) => {
      const before = kept.find((each) => each.room === planned.room);
      return {
        ...planned,
        holds: holdsOf(layout, planned.room),
        seenAt: before?.seenAt ?? null,
        items: before?.items ?? []
      };
    })
  };
}

/** The report with one room's floor as the sort left it. A room not in the house changes nothing. */
export function withRoomSeen(
  report: HouseReport,
  room: RoomId,
  items: readonly ReportItem[],
  at: number
): HouseReport {
  if (!report.rooms.some((each) => each.room === room)) return report;
  return {
    ...report,
    at,
    rooms: report.rooms.map((each) =>
      each.room === room ? { ...each, seenAt: at, items: items.map((item) => ({ ...item })) } : each
    )
  };
}

/** The copies a list comes to. */
export function copiesIn(room: { items: readonly ReportItem[] }): number {
  return room.items.reduce((sum, item) => sum + item.count, 0);
}

/** Its kind is kept in another room, or nothing in the realm names it. */
export function isStray(item: ReportItem): boolean {
  return item.belongs !== null || item.unknown;
}

/** The copies in a room that are out of place (`isStray`). */
export function outOfPlace(room: { items: readonly ReportItem[] }): number {
  return copiesIn({ items: room.items.filter(isStray) });
}

function isReportItem(value: unknown): value is ReportItem {
  if (!isRecord(value)) return false;
  const { name, count, hidden, belongs, unknown } = value;
  return (
    typeof name === 'string' &&
    isCount(count) &&
    typeof hidden === 'boolean' &&
    (belongs === null || typeof belongs === 'string') &&
    typeof unknown === 'boolean'
  );
}

function isReportPlace(value: unknown): value is ReportPlace {
  return isRecord(value) && Number.isInteger(value['x']) && Number.isInteger(value['y']);
}

function isReportRoom(value: unknown): value is ReportRoom {
  if (!isRecord(value)) return false;
  const { room, name, holds, place, ways, seenAt, items } = value;
  return (
    typeof room === 'string' &&
    typeof name === 'string' &&
    Array.isArray(holds) &&
    holds.every((each) => SORT_CATEGORIES.some((known) => known === each)) &&
    (place === null || isReportPlace(place)) &&
    Array.isArray(ways) &&
    ways.every((each) => DIRECTIONS.some((known) => known === each)) &&
    (seenAt === null || typeof seenAt === 'number') &&
    Array.isArray(items) &&
    items.every(isReportItem)
  );
}

/** A report as the record file holds it (the file boundary). */
export function isHouseReport(value: unknown): value is HouseReport {
  if (!isRecord(value)) return false;
  const { house, at, rooms } = value;
  return (
    isCount(house) && typeof at === 'number' && Array.isArray(rooms) && rooms.every(isReportRoom)
  );
}
