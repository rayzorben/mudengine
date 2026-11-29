/**
 * Cells of a realm's `Rooms` table that its export got wrong, shipped as
 * `resources/world/room-corrections.csv` and laid over the source before any
 * reader sees the row. A row applies only where the room's map, number and
 * name and the cell's exported text all match, so it is inert in another
 * realm and in a re-export that fixed the cell. Each row names its evidence
 * (`mudengine-world` › parts/realm.md, *A cell the export got wrong*).
 */
import { parseCsv } from '../../shared/spell-messages';
import { roomId, type RoomId } from '../../shared/world';
import { t } from '../app/i18n';
import { DIRECTIONS } from './buildRealm';
import type { RealmSource, RealmTable } from './RealmSource';
import { loadRoomTable } from './roomTable';
import { text } from './values';

export type RoomColumn = (typeof DIRECTIONS)[number];

export interface RoomCorrection {
  name: string;
  column: RoomColumn;
  /** The cell as the export has it. */
  was: string;
  /** The cell as the realm has it. */
  now: string;
}

/** By `map/room`. */
export type RoomCorrections = ReadonlyMap<RoomId, readonly RoomCorrection[]>;

export const NO_ROOM_CORRECTIONS: RoomCorrections = new Map();

export const ROOM_CORRECTIONS_FILE = 'room-corrections.csv';

const asColumn = (raw: string): RoomColumn | null =>
  (DIRECTIONS as readonly string[]).includes(raw) ? (raw as RoomColumn) : null;

/** `map,room,name,column,was,now,evidence`; a row missing any of the first six is skipped. */
export function parseRoomCorrections(csv: string): RoomCorrections {
  const rooms = new Map<RoomId, RoomCorrection[]>();
  for (const row of parseCsv(csv).slice(1)) {
    const [map, room, name, column, was, now] = row.map((cell) => cell.trim());
    const m = Number(map);
    const r = Number(room);
    const at = asColumn(column ?? '');
    if (!Number.isInteger(m) || !Number.isInteger(r) || at === null) continue;
    if (!name || !was || !now) continue;
    const id = roomId(m, r);
    rooms.set(id, [...(rooms.get(id) ?? []), { name, column: at, was, now }]);
  }
  return rooms;
}

/** `rooms` with each matching cell replaced; rows and the table are copied, never written. */
export function correctRooms(rooms: RealmTable, corrections: RoomCorrections): RealmTable {
  if (corrections.size === 0) return rooms;
  return {
    ...rooms,
    rows: rooms.rows.map((row) => {
      const fixes = corrections.get(roomId(Number(row['Map Number']), Number(row['Room Number'])));
      if (fixes === undefined) return row;
      const name = text(row['Name']).trim();
      const matching = fixes.filter(
        (fix) => fix.name === name && text(row[fix.column]).trim() === fix.was
      );
      if (matching.length === 0) return row;
      return { ...row, ...Object.fromEntries(matching.map((fix) => [fix.column, fix.now])) };
    })
  };
}

/** `source` with its `Rooms` table read through `corrections`. */
export function correctedSource(source: RealmSource, corrections: RoomCorrections): RealmSource {
  return {
    path: source.path,
    kind: source.kind,
    tableNames: () => source.tableNames(),
    table: (name) => {
      const table = source.table(name);
      return table !== null && name.toLowerCase() === 'rooms'
        ? correctRooms(table, corrections)
        : table;
    },
    close: () => source.close()
  };
}

/** The shipped table from `dir`, or none with the reason said. */
export function loadRoomCorrections(
  dir: string,
  notify?: (message: string) => void
): RoomCorrections {
  return loadRoomTable(
    dir,
    ROOM_CORRECTIONS_FILE,
    (file, message) => t('notices.world.roomCorrections.readError', { file, message }),
    NO_ROOM_CORRECTIONS,
    parseRoomCorrections,
    notify
  );
}
