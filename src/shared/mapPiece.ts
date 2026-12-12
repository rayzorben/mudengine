/**
 * The Map card's ask and answer on the wire (`IpcApi.localMap`, todo
 * 20261102-1008-02).
 *
 * Main keeps a flat placement while the centre moves inside it, and numbers
 * it (`frame`). The answer states cells in that placement's own coordinates
 * with the centre's position (`at`), so a step inside one placement moves no
 * cell. The tab keeps the cells it was sent by placement (`MapCellStore`) and
 * says which rectangles of it it holds, and main sends only the cells outside
 * them. A lair's odds are the character's, not the realm's, so they ride
 * apart from the cells and are sent for the whole asked window every time.
 */
import { asMapWindow, NO_EXTENT, type MapBoss, type MapCell, type MapWindow } from './map';
import type { SurvivalLevel } from './survival';
import { isRecord } from './values';
import type { RoomId } from './world';

/** The rectangles of one placement a tab holds every cell of, in that placement's coordinates. */
export interface MapHeld {
  frame: number;
  windows: MapWindow[];
}

export interface MapAsk {
  /** The rectangle wanted, in cells from the asked room (`windowForView`). */
  window: MapWindow;
  /** What the tab already holds, or null for a whole answer. */
  held: MapHeld | null;
}

/** A cell position in a placement's coordinates. */
export interface MapAt {
  gx: number;
  gy: number;
}

export interface MapPiece {
  /** The placement the cells are stated in; `NO_FRAME` when there is none. */
  frame: number;
  centre: RoomId | null;
  /** Where the centre sits in the placement. */
  at: MapAt;
  /** The asked rectangle, moved into the placement's coordinates. */
  window: MapWindow;
  /** The placed cells inside `window` that no held rectangle covers, without `lairOdds` or `bossKilled`. */
  cells: MapCell[];
  /** Every lair inside `window` rated for this character, held or not. */
  odds: Partial<Record<RoomId, SurvivalLevel>>;
  /** When this character last killed each boss inside `window`, held or not, ms since the epoch. */
  kills: Partial<Record<RoomId, number>>;
  /** As `LocalMap`, over the whole placement. */
  dropped: number;
  placed: number;
  /** The placement's extent, in its own coordinates. */
  extent: MapWindow;
}

/**
 * What an answer reads beside the realm (`pieceOf`): this character's last
 * kill of a boss, from its fight log, and MegaMUD's name for a room's area.
 */
export interface PieceNotes {
  killed(boss: MapBoss): number | null;
  area(room: RoomId): string | null;
}

/** When this character last killed each named monster, by name; a name with no kill is left out. */
export type KillsOf = (names: readonly string[]) => Promise<ReadonlyMap<string, number>>;

/** No placement: the room is not in the realm, or there is no realm data. */
export const NO_FRAME = 0;

const ORIGIN: MapAt = Object.freeze({ gx: 0, gy: 0 });

export const NO_PIECE: MapPiece = Object.freeze({
  frame: NO_FRAME,
  centre: null,
  at: ORIGIN,
  window: NO_EXTENT,
  cells: [],
  odds: {},
  kills: {},
  dropped: 0,
  placed: 0,
  extent: NO_EXTENT
});

/** A window moved by `at`: from the centre's cells into the placement's, or back with `-1`. */
export function shiftWindow(window: MapWindow, at: MapAt, sign: 1 | -1 = 1): MapWindow {
  return {
    minX: window.minX + sign * at.gx,
    maxX: window.maxX + sign * at.gx,
    minY: window.minY + sign * at.gy,
    maxY: window.maxY + sign * at.gy
  };
}

/**
 * An ask off the wire, or null when its window is unreadable. A held part
 * that does not parse, or lists more than `maxHeld` rectangles, is dropped
 * and the answer is whole: it costs bytes, never a wrong picture.
 */
export function asMapAsk(value: unknown, maxHeld: number): MapAsk | null {
  if (typeof value !== 'object' || value === null) return null;
  const { window, held } = value as Record<string, unknown>;
  const asked = asMapWindow(window);
  if (asked === null) return null;
  return { window: asked, held: asHeld(held, maxHeld) };
}

function asHeld(value: unknown, maxHeld: number): MapHeld | null {
  if (typeof value !== 'object' || value === null) return null;
  const { frame, windows } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(frame) || (frame as number) <= NO_FRAME) return null;
  if (!Array.isArray(windows) || windows.length > maxHeld) return null;
  const parsed: MapWindow[] = [];
  for (const window of windows) {
    const read = asMapWindow(window);
    if (read === null) return null;
    parsed.push(read);
  }
  return { frame: frame as number, windows: parsed };
}

/**
 * An answer off the wire, or null when it is unreadable. A shared character's
 * answer comes from its sharer's install, whose build may predate a field: odds,
 * kills or exits' rooms it does not send are none known, never a map left undrawn.
 */
export function asMapPiece(value: unknown): MapPiece | null {
  if (!isRecord(value)) return null;
  const { frame, centre, at, window, cells, odds, kills, dropped, placed, extent } = value;
  if (frame === NO_FRAME) return NO_PIECE;
  const asked = asMapWindow(window);
  const whole = asMapWindow(extent);
  const where = asMapAt(at);
  if (!Number.isSafeInteger(frame) || typeof centre !== 'string' || !Array.isArray(cells)) {
    return null;
  }
  if (asked === null || whole === null || where === null) return null;
  if (!Number.isSafeInteger(dropped) || !Number.isSafeInteger(placed)) return null;
  if (!cells.every(isPlacedCell)) return null;
  return {
    frame: frame as number,
    centre: centre as RoomId,
    at: where,
    window: asked,
    // Where an exit leads is not known from a build that does not say: no corridor is drawn for it.
    cells: cells.map((cell) => (isRecord(cell.to) ? cell : { ...cell, to: {} })),
    odds: isRecord(odds) ? (odds as MapPiece['odds']) : {},
    kills: isRecord(kills) ? (kills as MapPiece['kills']) : {},
    dropped: dropped as number,
    placed: placed as number,
    extent: whole
  };
}

function asMapAt(value: unknown): MapAt | null {
  if (!isRecord(value)) return null;
  const { gx, gy } = value;
  return Number.isSafeInteger(gx) && Number.isSafeInteger(gy)
    ? { gx: gx as number, gy: gy as number }
    : null;
}

/** A cell the store can key and place; what it draws beside that is the answering build's. */
function isPlacedCell(value: unknown): value is MapCell {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    Number.isSafeInteger(value['gx']) &&
    Number.isSafeInteger(value['gy'])
  );
}
