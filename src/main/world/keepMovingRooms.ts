/**
 * The rooms on a timer, shipped as
 * `resources/world/keep-moving-rooms.csv`: the first floor of the Great
 * Pyramid (12/1800 to 12/1920, the same rooms in stock MajorMUD and
 * Paradigm), which the realm runs a timer on (the user, 2026-12-11).
 * `buildRealm` marks a room where its map, number and name all match a row
 * (format 91); there no rest is taken and nothing waits for the party's
 * health or mana, while heals are still cast
 * (`mudengine-automation` › parts/recovery.md).
 */
import { t } from '../app/i18n';
import { loadRoomTable, parseRoomTable, type RoomTable } from './roomTable';

/** Room name by `map/room`, for every room the table names. */
export type KeepMovingRooms = RoomTable;

export const NO_KEEP_MOVING_ROOMS: KeepMovingRooms = new Map();

export const KEEP_MOVING_ROOMS_FILE = 'keep-moving-rooms.csv';

export const parseKeepMovingRooms = parseRoomTable;

/** The shipped table from `dir`, or none with the reason said. */
export function loadKeepMovingRooms(
  dir: string,
  notify?: (message: string) => void
): KeepMovingRooms {
  return loadRoomTable(
    dir,
    KEEP_MOVING_ROOMS_FILE,
    (file, message) => t('notices.world.keepMovingRooms.readError', { file, message }),
    NO_KEEP_MOVING_ROOMS,
    parseKeepMovingRooms,
    notify
  );
}
