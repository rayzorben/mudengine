/**
 * Where the map writes its areas' names zoomed out, so no name covers another
 * (user, 2026-12-06: the names east of Silvermere were written over each
 * other). The largest area writes its name first. A name that would cover one
 * already written moves up or down inside its own area, and otherwise waits
 * for a closer zoom; so does a name larger than its area is on screen, and a
 * name already written nearby. Pure, in pixels at the zoom asked about; the
 * pan moves nothing. See `mudengine-ui` › `parts/map.md`, *The exit compass*.
 */
import type { MapArea } from '@shared/areas';
import { MAP_CELL } from '@shared/map';

/** The tuning a placement reads (`mapArea*`), handed in so this stays pure. */
export interface AreaNameSizes {
  /** The fewest rooms an area is named at. */
  smallest: number;
  px: number;
  mediumRooms: number;
  mediumPx: number;
  largeRooms: number;
  largePx: number;
  /** One name is written once within this many pixels. */
  apartPx: number;
  /** The share of a name's box its area's rooms must cover on screen before it is written. */
  cover: number;
  /** How many of its own heights a name may move each way to clear another. */
  moves: number;
}

/** A name to write: where, in map units, and how large and wide, in pixels. */
export interface PlacedName {
  area: MapArea;
  x: number;
  y: number;
  px: number;
  width: number;
}

/**
 * A letter's width as a share of the name's size. The names are written in
 * the fixed-pitch face and spaced to exactly this (`textLength`), so the box
 * reckoned here is the box drawn whatever face resolves. 0.6 is the shipped
 * face's own advance: LucidaProgrammer's `M` is 1234 of 2048 units.
 */
export const NAME_ADVANCE = 0.6;

/** Clear space round a name, in pixels. */
const PAD = { x: 10, y: 8 } as const;

function sizeOf(rooms: number, sizes: AreaNameSizes): number {
  if (rooms >= sizes.largeRooms) return sizes.largePx;
  if (rooms >= sizes.mediumRooms) return sizes.mediumPx;
  return sizes.px;
}

export function placeAreaNames(
  areas: readonly MapArea[],
  perRoom: number,
  sizes: AreaNameSizes
): PlacedName[] {
  if (!Number.isFinite(perRoom) || perRoom <= 0) return [];
  // Pixels per map unit.
  const scale = perRoom / MAP_CELL;
  const ranked = areas
    .filter((area) => area.rooms.length >= sizes.smallest)
    // The largest first; equals in a fixed order, so a redraw places them alike.
    .sort(
      (a, b) =>
        b.rooms.length - a.rooms.length || a.name.localeCompare(b.name) || a.x - b.x || a.y - b.y
    );
  const boxes: Array<{ name: string; x: number; y: number; w: number; h: number }> = [];
  const placed: PlacedName[] = [];
  for (const area of ranked) {
    const px = sizeOf(area.rooms.length, sizes);
    const width = area.name.length * px * NAME_ADVANCE;
    const w = width + PAD.x;
    const h = px + PAD.y;
    if (area.rooms.length * perRoom * perRoom < w * h * sizes.cover) continue;
    const x = area.x * scale;
    const home = area.y * scale;
    if (
      boxes.some(
        (box) => box.name === area.name && Math.hypot(box.x - x, box.y - home) < sizes.apartPx
      )
    ) {
      continue;
    }
    const reach = Math.min(sizes.moves, Math.floor(((area.bottom - area.top) * scale) / 2 / h));
    const offsets = [0];
    for (let move = 1; move <= reach; move += 1) offsets.push(-move * h, move * h);
    for (const offset of offsets) {
      const y = home + offset;
      const covers = boxes.some(
        (box) => Math.abs(box.x - x) < (box.w + w) / 2 && Math.abs(box.y - y) < (box.h + h) / 2
      );
      if (covers) continue;
      boxes.push({ name: area.name, x, y, w, h });
      placed.push({ area, x: area.x, y: y / scale, px, width });
      break;
    }
  }
  return placed;
}
