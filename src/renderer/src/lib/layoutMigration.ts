import { isRecord } from '@shared/values';

import { FIXED_ABOVE, isCardId } from './cards';
import { inReadingOrder, KEPT_COLUMNS, preferredSize } from './railCards';
import { CELLS_PER_ROW, type GridSpot } from './railGrid';

/** The rail as laid out now, in px: its height, a console row of the grid, and the gap between cards. */
export interface RailMeasure {
  rail: number;
  row: number;
  gap: number;
}

/**
 * A stored card layout from before the rail was a grid (todo 09, 2026-10-03)
 * kept each dragged card's height as `heights`, a fraction of the rail. This
 * turns each into `sizes` in console rows, the box the card had and the gap
 * under it in whole rows, against the rail as laid out now, and drops the
 * old key. A layout without it comes back as the same
 * object, so the caller can tell a migration from a read.
 *
 * The rail's order carries over as it is: the cards take the first free
 * spots in that order, which is the order they stood in. See `mudengine-ui` ›
 * `parts/cards.md`, *The card rail is a grid*.
 */
export function withGridSizes(
  raw: Record<string, unknown>,
  measure: () => RailMeasure
): Record<string, unknown> {
  if (!('heights' in raw)) return raw;
  const { heights, ...rest } = raw;
  const { rail, row, gap } = measure();
  const sizes: Record<string, { h: number }> = {};
  if (typeof heights === 'object' && heights !== null && rail > 0 && row > 0) {
    for (const [id, fraction] of Object.entries(heights as Record<string, unknown>)) {
      if (typeof fraction === 'number' && Number.isFinite(fraction)) {
        sizes[id] = { h: Math.round((fraction * rail + gap) / row) };
      }
    }
  }
  return { ...rest, sizes };
}

/** The card rail's narrowest then, in console rows' width: what a card with no width of its own took. */
const ACROSS_THEN = 17;

/**
 * The size each card stood at before it had a preferred box (todo 06,
 * 2026-10-05), in console rows: down, and `ACROSS_THEN` across but for the
 * four tables that needed 20. A ledger of what was drawn then, for the
 * layouts kept then.
 */
const BEFORE_PREFERRED: Record<string, [rows: number, across?: number]> = {
  toolbar: [4],
  self: [21, 20],
  vitals: [13],
  combat: [13],
  room: [14],
  map: [25],
  builder: [33],
  navigation: [14],
  party: [14],
  notifications: [15],
  realm: [14],
  players: [14],
  gang: [13],
  inventory: [14, 20],
  banks: [12],
  shops: [14, 20],
  quests: [27, 20],
  hunting: [13],
  conversation: [15],
  reference: [13],
  stats: [13],
  extension: [31],
  session: [13],
  link: [14],
  automation: [14],
  stream: [15]
};

/**
 * A stored card layout from before it kept the width of the rail its spots
 * and sizes are cells of (todo 06, 2026-10-05). This adds that width, read
 * as the arrangement's own right edge: the rails it was taken from were
 * arranged to fill it. A card with a spot and no size is given the size it
 * was drawn at then, so the arrangement is drawn as it was rather than at
 * the preferred sizes, and the rail's order is put in reading order, which a
 * stacked rail draws. A layout with nothing to add comes back as the same
 * object.
 */
export function withRailColumns(raw: Record<string, unknown>): Record<string, unknown> {
  if (typeof raw['columns'] === 'number') return raw;
  const spots = entries(raw['spots']);
  const sizes = entries(raw['sizes']);
  if (Object.keys(spots).length === 0 && Object.keys(sizes).length === 0) return raw;
  const number = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  const given: Record<string, Record<string, unknown>> = { ...sizes };
  for (const id of Object.keys(spots)) {
    const before = BEFORE_PREFERRED[id];
    if (given[id] === undefined && before !== undefined) {
      given[id] = { w: before[1] ?? ACROSS_THEN, h: before[0] };
    }
  }
  const edges = [
    ACROSS_THEN,
    ...Object.entries(spots).map(
      ([id, spot]) => (number(spot['x']) ?? 0) + (number(given[id]?.['w']) ?? ACROSS_THEN)
    ),
    ...Object.values(given).map((size) => number(size['w']) ?? 0)
  ];
  const placed: Record<string, GridSpot> = {};
  for (const [id, spot] of Object.entries(spots)) {
    const x = number(spot['x']);
    const y = number(spot['y']);
    if (x !== null && y !== null) placed[id] = { x, y };
  }
  const order = Array.isArray(raw['rail'])
    ? inReadingOrder(
        (raw['rail'] as unknown[]).filter((id) => typeof id === 'string'),
        placed
      )
    : raw['rail'];
  return { ...raw, rail: order, sizes: given, columns: Math.round(Math.max(...edges)) };
}

/** What a stored arrangement's cells are multiplied by: those kept before `cellsPerRow` are whole rows. */
export function cellScale(raw: Record<string, unknown>): number {
  return raw['cellsPerRow'] === CELLS_PER_ROW ? 1 : CELLS_PER_ROW;
}

/**
 * A stored arrangement in cells of `CELLS_PER_ROW` to a console row (Ray,
 * 2026-12-29). One kept while a cell was a whole row has its spots, sizes and
 * width multiplied, so every card is drawn where it was; one already in these
 * cells comes back as the same object. A figure that is not a number is left
 * for the reader to refuse.
 *
 * A placed card kept no size where it had the preferred one, which was rounded
 * to whole rows: it is given that size first. Worked out again in the smaller
 * cells it can come out one wider and push the card beside it down the rail.
 */
export function withCellsPerRow(raw: Record<string, unknown>): Record<string, unknown> {
  const scale = cellScale(raw);
  if (scale === 1) return raw;
  const width = raw['columns'];
  const columns = typeof width === 'number' && width > 0 ? width : KEPT_COLUMNS / scale;
  const sizes = entries(raw['sizes']);
  for (const id of Object.keys(entries(raw['spots']))) {
    if (!isCardId(id)) continue;
    const { w, h } = preferredSize(id, columns);
    sizes[id] = { w, h: h / scale, ...sizes[id] };
  }
  const cells = (value: unknown): unknown => (typeof value === 'number' ? value * scale : value);
  const boxes = (
    kept: Record<string, Record<string, unknown>>
  ): Record<string, Record<string, unknown>> =>
    Object.fromEntries(
      Object.entries(kept).map(([id, box]) => [
        id,
        Object.fromEntries(Object.entries(box).map(([side, n]) => [side, cells(n)]))
      ])
    );
  return {
    ...raw,
    spots: boxes(entries(raw['spots'])),
    sizes: boxes(sizes),
    columns: columns * scale,
    cellsPerRow: CELLS_PER_ROW
  };
}

/**
 * Whether a stored layout already has every card in `FIXED_ABOVE` docked
 * above the console and open (user, 2026-11-02). One that does not is read
 * with them back in the strip (`normalizeLayout`) and written back, the old
 * value kept under `<key>.before-toolbar`.
 */
export function keepsFixedCards(raw: Record<string, unknown>): boolean {
  const list = (key: string): unknown[] => (Array.isArray(raw[key]) ? raw[key] : []);
  const elsewhere = [
    ...list('rail'),
    ...list('below'),
    ...list('away'),
    ...list('rolled'),
    ...list('floats').map((entry) => (isRecord(entry) ? entry['id'] : undefined))
  ];
  return FIXED_ABOVE.every((id) => list('above').includes(id) && !elsewhere.includes(id));
}

/** A stored block of entries keyed by card, as far as each is an object. */
function entries(value: unknown): Record<string, Record<string, unknown>> {
  if (typeof value !== 'object' || value === null) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, Record<string, unknown>] =>
        typeof entry[1] === 'object' && entry[1] !== null
    )
  );
}
