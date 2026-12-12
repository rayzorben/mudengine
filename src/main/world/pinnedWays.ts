/**
 * The ways walked one fixed way, shipped as `resources/world/pinned-ways.csv`:
 * the fourth floor of the Great Pyramid (12/2052, the same in stock MajorMUD
 * and Paradigm), whose way in lets through only a character the way out has
 * cast a spell on, which no exit can say (the user, 2026-12-12).
 * `buildRealm` writes a row's moves on its first room where the map, number
 * and name all match (format 96, `WorldRoom.pinnedWays`); the router walks
 * them as one way and the exits on it with a requirement only as part of it
 * (`navigation/pinnedWays.ts`, `mudengine-world` › parts/routing.md).
 */
import { t } from '../app/i18n';
import { parseCsv } from '../../shared/spell-messages';
import { asDirection, roomId, type Direction, type RoomId } from '../../shared/world';
import { loadRoomTable } from './roomTable';

/** One row: the first room's name, for the join, and the moves from it. */
export interface PinnedWayRow {
  readonly name: string;
  readonly steps: readonly Direction[];
}

/** The rows by their first room, `map/room`. */
export type PinnedWays = ReadonlyMap<RoomId, readonly PinnedWayRow[]>;

export const NO_PINNED_WAYS: PinnedWays = new Map();

export const PINNED_WAYS_FILE = 'pinned-ways.csv';

/** `map,room,name,steps,…`; a row with a move that is not a compass word is left out whole. */
export function parsePinnedWays(text: string): PinnedWays {
  const ways = new Map<RoomId, PinnedWayRow[]>();
  for (const [map, room, name, steps] of parseCsv(text).slice(1)) {
    const m = Number(map);
    const r = Number(room);
    const named = name?.trim() ?? '';
    const moves = (steps ?? '').split(',').map((word) => asDirection(word.trim()));
    if (!Number.isInteger(m) || !Number.isInteger(r) || named.length === 0) continue;
    if (moves.length === 0 || moves.some((move) => move === null)) continue;
    const id = roomId(m, r);
    ways.set(id, [...(ways.get(id) ?? []), { name: named, steps: moves as Direction[] }]);
  }
  return ways;
}

/** The shipped table from `dir`, or none with the reason said. */
export function loadPinnedWays(dir: string, notify?: (message: string) => void): PinnedWays {
  return loadRoomTable(
    dir,
    PINNED_WAYS_FILE,
    (file, message) => t('notices.world.pinnedWays.readError', { file, message }),
    NO_PINNED_WAYS,
    parsePinnedWays,
    notify
  );
}
