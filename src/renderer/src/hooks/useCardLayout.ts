import { useCallback, useMemo, useState } from 'react';

import type { SessionId } from '@shared/ipc';
import { isFontSize } from '@shared/config';
import { isMapLegendLayout } from '@shared/map';
import { isHexColour } from '@shared/colour';
import { asWalkedMinutes } from '@shared/walked';
import { isThemeId, type Appearance, type ThemeId } from '@shared/themes';
import { isTalkLayout, isTalkStamp } from '@shared/talk';
import { isStatsGraph, STATS_WINDOW_HOURS } from '@shared/tally';
import { sameJson } from '@shared/values';

import {
  CARDS,
  describeCardChange,
  isCardId,
  isConsoleCard,
  isFixedCard,
  LEAST_CARD,
  MIN_FLOAT,
  NO_CARD_SETTINGS,
  settingsChanges,
  staysPut,
  type CardId,
  type CardLayout,
  type CardLayoutApi,
  type CardSettings,
  type FloatState,
  type LayoutKind,
  type RailArrangement,
  type Strip
} from '../lib/cards';
import { describeOutside, readScreenBox, screenBox } from '../lib/cardWindow';
import {
  cellScale,
  keepsFixedCards,
  withCellsPerRow,
  withGridSizes,
  withRailColumns,
  type RailMeasure
} from '../lib/layoutMigration';
import {
  inPreferredOrder,
  inReadingOrder,
  KEPT_COLUMNS,
  preferredSize,
  standsOn
} from '../lib/railCards';
import {
  CELLS_PER_ROW,
  keptInside,
  scaled,
  type GridBox,
  type GridSize,
  type GridSpot,
  type RailWidth
} from '../lib/railGrid';
import { reordered } from '../lib/reorder';
import { clamp, inWorkspace } from '../lib/workspaceBox';
import { gridCell, gridGap } from './useRailGrid';

const IDS: readonly CardId[] = CARDS.map((card) => card.id);

/**
 * Put away unless a player has said otherwise (user, 2026-10-06): the rail
 * ships as festus keeps it, Map, Vitals, Combat, Combat Stats, Navigation and
 * Talk, with the party floating over the console (`DEFAULT_FLOATS`). Every
 * other card is put away, reached from the put-away chip or the palette. The
 * diagnostics cards stay on the rail, drawn only while their group is open
 * (`isDiagnosticCard`).
 */
const DEFAULT_AWAY: readonly CardId[] = [
  'self',
  'room',
  'gameMap',
  'builder',
  'notifications',
  'realm',
  'players',
  'gang',
  'inventory',
  'banks',
  'shops',
  'bosses',
  'quests',
  'hunting',
  'gear',
  'reference',
  'extension',
  'automations'
];

/**
 * The two alphas a floating card is drawn with, from the one slider.
 *
 * Fill 25–100%, text 60–100%. Below the top the fill is the more transparent
 * of the two, so at every setting that shows the game a *number* on the card
 * is more legible than the panel it sits on — a card you can see through is
 * useful where a readout you can see through is not.
 *
 * **The ceiling is the player's to remove and is gone** (2026-09-15, todo 04).
 * It was 60%, then 90%, each time on the argument that a card hiding the game
 * completely is one somebody would close rather than move — which is a reason
 * to ship the slider low, not a reason to withhold the end of it. Whether this
 * particular card, on this particular monitor, is worth the console behind it
 * is the player's call, and it is made by dragging the slider; a maximum that
 * refuses it is the client overruling a decision it asked for.
 *
 * **The floor stays**, and is the one end that is not a preference: a card
 * that can be made invisible is one that cannot be found to be dragged back.
 */
export const FLOAT_FILL = { min: 0.25, max: 1 } as const;
export const FLOAT_TEXT = { min: 0.6, max: 1 } as const;

export function floatAlphas(solidity: number): { fill: number; text: number } {
  const t = clamp(solidity, 0, 1);
  return {
    fill: FLOAT_FILL.min + t * (FLOAT_FILL.max - FLOAT_FILL.min),
    text: FLOAT_TEXT.min + t * (FLOAT_TEXT.max - FLOAT_TEXT.min)
  };
}

/** Where on the slider a stated fill alpha sits. The inverse of `floatAlphas`. */
export function solidityForFill(fill: number): number {
  return clamp((fill - FLOAT_FILL.min) / (FLOAT_FILL.max - FLOAT_FILL.min), 0, 1);
}

/**
 * The fill a card dropped over the console is drawn at.
 *
 * 90%, which was the top of the slider until the ceiling went (todo 04) and is
 * still what a float ought to look like before anybody has touched it: solid
 * enough to read against a busy console, and see-through enough that the point
 * of floating it rather than railing it is visible without dragging anything.
 *
 * It ships **below** the top rather than at it, which it did not before. With
 * a ceiling of 90% those were the same place; with no ceiling, shipping at the
 * top would make every new float opaque and quietly undo the thing the slider
 * exists to offer. The end of the slider is now somewhere the player goes, not
 * somewhere they start.
 */
const DEFAULT_FLOAT_FILL = 0.9;

/** The activity log's line for a float put on the rail by its Dock button. */
const DOCKED_ON_RAIL = 'docked: on the rail';
/** What the log is told when the console is let go past the window's edge. */
const CONSOLE_STAYS = 'own window: refused, the console stays in this window';

/** A card dropped over the console with no size of its own gets this one. */
export const DEFAULT_FLOAT = {
  w: 0.26,
  h: 0.3,
  solidity: solidityForFill(DEFAULT_FLOAT_FILL)
} as const;

/**
 * The cards a float's shipped size is too small for, each with its own, in
 * fractions of the workspace: the quest book wide and short, for the book and
 * the opened quest's steps side by side (user, 2026-12-01), and the loop
 * builder three quarters of the workspace each way, centred (issue 11,
 * 2026-12-12), for a map somebody clicks rooms on beside its stops.
 */
const FLOAT_SIZES: Partial<Record<CardId, { w: number; h: number }>> = {
  quests: { w: 0.6, h: 0.45 },
  builder: { w: 0.75, h: 0.75 }
};

/** Where a float of this size sits centred on the workspace. */
export function centredFloat(size: { w: number; h: number }): { x: number; y: number } {
  return { x: (1 - size.w) / 2, y: (1 - size.h) / 2 };
}

/** How big a card dropped over the console with no size of its own is. */
export function floatSizeOf(id: CardId): { w: number; h: number } {
  return FLOAT_SIZES[id] ?? DEFAULT_FLOAT;
}

/**
 * Cards whose shipped home is over the console: the party where festus keeps
 * it, solid, in the console's upper middle (user, 2026-10-06).
 */
const DEFAULT_FLOATS: readonly FloatState[] = [
  { id: 'party', x: 0.372, y: 0.284, w: 0.206, h: 0.184, solidity: 1 }
];

/**
 * The floats with one moved to the end, which is the top of the paint order.
 * The same list back when it is already there, so a click on the front card
 * does not write the layout for nothing.
 */
export function raised(floats: readonly FloatState[], id: CardId): readonly FloatState[] {
  const index = floats.findIndex((entry) => entry.id === id);
  if (index === -1 || index === floats.length - 1) return floats;
  const found = floats[index]!;
  return [...floats.slice(0, index), ...floats.slice(index + 1), found];
}

/**
 * The layout with a card put into a strip at a gap, from wherever it was.
 *
 * The gap is counted the way the drag measures it — **among the strip's cards
 * as drawn, the dragged one included** — so a card already in that strip goes
 * through `reordered`, which knows that a gap past the card's own place is
 * one too far once the card is lifted out. Inserting at the raw gap into the
 * list *without* the card put every downward move one slot too far, for as
 * long as the rail could be dragged: the gap drawn between the second and
 * third cards landed the card third. It went unnoticed because the smoke
 * run only ever dragged a card *up*, and was found the day the gap started
 * being drawn with `reordered` and stopped agreeing with the drop.
 *
 * A card from another lane, a float or the picker has no place in this list
 * yet, and the raw gap is exactly where it goes.
 */
export function docked(current: CardLayout, id: CardId, strip: Strip, index: number): CardLayout {
  const here = current[strip];
  if (here.includes(id)) {
    const next = reordered(here, id, index);
    return next === here ? current : { ...current, [strip]: [...next] };
  }
  const base = without(current, id);
  const list = base[strip];
  const at = clamp(index, 0, list.length);
  return { ...base, [strip]: [...list.slice(0, at), id, ...list.slice(at)] };
}

/**
 * The layout with a card standing on the rail in `box`, cells of `rail` as
 * drawn. The same layout back when nothing moved, so a drop into the card's
 * own cells writes nothing.
 *
 * On a rail that stands the arrangement, every other card is written down at
 * the row `drawn` has it on, so what was on screen is what is kept, and the
 * whole arrangement in cells of `rail` (todo 06), so cards that met meet on
 * any rail. The rail's order becomes the order the cards are read in, which
 * a stacked rail draws them in.
 *
 * A stacked rail draws the rail's order, not the arrangement, so a placement
 * there writes only where in that order the card goes and the height it was
 * given: the arrangement is drawn again as kept when the rail widens.
 */
export function placed(
  current: CardLayout,
  id: CardId,
  box: GridBox,
  drawn: ReadonlyMap<CardId, GridBox>,
  rail: RailWidth
): CardLayout {
  const base = current.rail.includes(id) ? current : without(current, id);
  const next = rail.stacked
    ? stackedIn(base, id, box, drawn)
    : laidOut(base, id, box, drawn, rail.columns);
  const same =
    base === current &&
    next.columns === current.columns &&
    next.rail.every((card, i) => current.rail[i] === card) &&
    sameEntries(next.spots, current.spots, (a, b) => a.x === b.x && a.y === b.y) &&
    sameEntries(next.sizes, current.sizes, (a, b) => a.w === b.w && a.h === b.h);
  return same ? current : next;
}

/**
 * The layout with the rail's arrangement put back as `kept` had it: the order,
 * spots and sizes of the cards on the rail now, in cells of `kept`'s rail. A
 * card put on the rail since takes the highest free cells where it is wanted,
 * after the rest in the order.
 */
export function restoredRail(current: CardLayout, kept: RailArrangement): CardLayout {
  const on = (card: CardId): boolean => current.rail.includes(card);
  const spots: Partial<Record<CardId, GridSpot>> = {};
  for (const card of kept.rail) {
    const spot = kept.spots[card];
    if (spot && on(card)) spots[card] = spot;
  }
  return {
    ...current,
    rail: [...kept.rail.filter(on), ...current.rail.filter((card) => !kept.rail.includes(card))],
    spots,
    sizes: kept.sizes,
    columns: kept.columns
  };
}

/** A size kept in cells of a rail `columns` wide, or none where it is the preferred one. */
function keepSize(
  sizes: Partial<Record<CardId, GridSize>>,
  card: CardId,
  size: GridSize,
  columns: number
): void {
  const wanted = preferredSize(card, columns);
  if (size.w !== wanted.w || size.h !== wanted.h) sizes[card] = { w: size.w, h: size.h };
  else delete sizes[card];
}

/** `placed` on a rail that stands the arrangement: all of it written against this rail. */
function laidOut(
  base: CardLayout,
  id: CardId,
  box: GridBox,
  drawn: ReadonlyMap<CardId, GridBox>,
  columns: number
): CardLayout {
  const cards = base.rail.includes(id) ? base.rail : [...base.rail, id];
  const sizes: Partial<Record<CardId, GridSize>> = {};
  // A size kept for a card not drawn is brought to this rail with the rest.
  for (const [card, size] of Object.entries(base.sizes) as Array<[CardId, GridSize]>) {
    const across = scaled({ x: 0, y: 0, ...size }, base.columns, { columns, stacked: false });
    keepSize(sizes, card, { w: across.w, h: size.h }, columns);
  }
  const spots: Partial<Record<CardId, GridSpot>> = {};
  for (const card of cards) {
    const row = card === id ? box : drawn.get(card);
    if (row === undefined) continue;
    const at = card === id ? box : { ...standsOn(card, base, columns), y: row.y };
    spots[card] = { x: at.x, y: at.y };
    keepSize(sizes, card, at, columns);
  }
  return { ...base, rail: inReadingOrder(cards, spots), spots, sizes, columns };
}

/** `placed` on a stacked rail: where the card goes in the rail's order, and its height. */
function stackedIn(
  base: CardLayout,
  id: CardId,
  box: GridBox,
  drawn: ReadonlyMap<CardId, GridBox>
): CardLayout {
  const others = base.rail.filter((card) => card !== id);
  let index = 0;
  others.forEach((card, i) => {
    const at = drawn.get(card);
    if (at !== undefined && at.y < box.y) index = i + 1;
  });
  const rail = [...others.slice(0, index), id, ...others.slice(index)];
  const sizes = { ...base.sizes };
  const given = sizes[id] ?? preferredSize(id, base.columns);
  if (box.h !== given.h) keepSize(sizes, id, { w: given.w, h: box.h }, base.columns);
  return { ...base, rail, sizes };
}

/** Two sparse records with the same keys and equal values, whatever order they were built in. */
function sameEntries<T>(
  a: Partial<Record<CardId, T>>,
  b: Partial<Record<CardId, T>>,
  equal: (one: T, two: T) => boolean
): boolean {
  const keys = Object.keys(a) as CardId[];
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => {
    const one = a[key];
    const two = b[key];
    return one !== undefined && two !== undefined && equal(one, two);
  });
}

/**
 * The float a card gets when it is lifted — from a lane, or from where it was
 * already floating.
 *
 * **What is the card's own comes across**: how solid it is, and whether it is
 * pinned into view whichever character is shown. Nothing lifted a card that
 * was already floating until a snap did (todo 02, 2026-09-13), so a pin
 * dropped here would have taken a card out of view on the next character
 * switch because somebody lined it up with its neighbour. What is *not* its
 * own — where it is, and how big — is the caller's to state, and falls back to
 * what it had and then to what this card's float ships at (`floatSizeOf`).
 */
export function lifted(
  id: CardId,
  existing: FloatState | undefined,
  at: { x: number; y: number },
  size?: { w: number; h: number }
): FloatState {
  return {
    id,
    ...inWorkspace(
      {
        x: at.x,
        y: at.y,
        w: size?.w ?? existing?.w ?? floatSizeOf(id).w,
        h: size?.h ?? existing?.h ?? floatSizeOf(id).h
      },
      MIN_FLOAT
    ),
    solidity: existing?.solidity ?? DEFAULT_FLOAT.solidity,
    ...(existing?.pinned === true ? { pinned: true } : {})
  };
}

/** Every operation is "take it out of wherever it was, then put it back". */
function without(current: CardLayout, id: CardId): CardLayout {
  return {
    rail: current.rail.filter((entry) => entry !== id),
    above: current.above.filter((entry) => entry !== id),
    below: current.below.filter((entry) => entry !== id),
    floats: current.floats.filter((entry) => entry.id !== id),
    away: current.away.filter((entry) => entry !== id),
    // Placement, not preference: moving a card must not reset what is set on it.
    settings: current.settings,
    // Nor the size it was dragged to: a card floated and docked again is back
    // at the size somebody chose for it, not the size it shipped at.
    sizes: current.sizes,
    // Its spot it gives up: back on the rail it takes the highest free cells
    // where it is wanted, rather than landing on a card put there while it
    // was away.
    spots: Object.fromEntries(Object.entries(current.spots).filter(([card]) => card !== id)),
    // Nor whether it was rolled up. A card rolled up on the rail and then
    // dragged over the console is the same card, and unrolling it to move it
    // would be the client undoing a choice in order to honour another.
    rolled: current.rolled,
    // The rail its spots and sizes are cells of goes with them.
    columns: current.columns,
    cellsPerRow: current.cellsPerRow
  };
}

/** A card joins the rail with no spot, so it takes the highest free cells where it is wanted. */
function onRail(current: CardLayout, id: CardId): CardLayout {
  const base = without(current, id);
  return { ...base, rail: [...base.rail, id] };
}

/**
 * Which cards a stored layout says are rolled up.
 *
 * Parsed like every other stored list: anything that is not a card this build
 * has is dropped, and a card named twice is held once — a duplicate would make
 * `roll(id, false)` leave one copy behind and read as a toggle that did
 * nothing.
 */
function readRolled(value: unknown): CardId[] {
  if (!Array.isArray(value)) return [];
  const out: CardId[] = [];
  for (const id of value) if (isCardId(id) && !out.includes(id)) out.push(id);
  return out;
}

/** A whole number of cells, from `localStorage` where anything may have been. */
function cells(value: unknown, least: number): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(least, Math.round(value))
    : null;
}

/**
 * What a stored sizes block actually says, card by card.
 *
 * Parsed, not trusted, like the floats: a figure that is not a number is the
 * card's preferred one on a rail `columns` wide, and one under the least a
 * card may be is raised to it, so no card can be stored at a size it cannot
 * be dragged back from. A size that is the preferred one is not kept, so a
 * later build's preferred size reaches it.
 */
function readSizes(value: unknown, columns: number): Partial<Record<CardId, GridSize>> {
  if (typeof value !== 'object' || value === null) return {};
  const out: Partial<Record<CardId, GridSize>> = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isCardId(id) || typeof raw !== 'object' || raw === null) continue;
    const found = raw as Record<string, unknown>;
    const wanted = preferredSize(id, columns);
    const w = Math.min(columns, cells(found['w'], LEAST_CARD.w) ?? wanted.w);
    const h = cells(found['h'], LEAST_CARD.h) ?? wanted.h;
    keepSize(out, id, { w, h }, columns);
  }
  return out;
}

/**
 * An arrangement of the rail kept before (auto layout's undo), parsed like a
 * stored layout's own; null where it is not one.
 */
export function readArrangement(value: unknown): RailArrangement | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = withCellsPerRow(value as Record<string, unknown>);
  if (!Array.isArray(raw['rail'])) return null;
  const rail: CardId[] = [];
  for (const id of raw['rail'] as unknown[]) if (isCardId(id) && !rail.includes(id)) rail.push(id);
  const columns = cells(raw['columns'], 1) ?? KEPT_COLUMNS;
  return {
    rail,
    spots: readSpots(raw['spots'], rail, columns),
    sizes: readSizes(raw['sizes'], columns),
    columns,
    cellsPerRow: CELLS_PER_ROW
  };
}

/** Where the rail's own cards stand; a spot for a card not on it is dropped. */
function readSpots(
  value: unknown,
  rail: readonly CardId[],
  columns: number
): Partial<Record<CardId, GridSpot>> {
  if (typeof value !== 'object' || value === null) return {};
  const out: Partial<Record<CardId, GridSpot>> = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isCardId(id) || !rail.includes(id) || typeof raw !== 'object' || raw === null) continue;
    const found = raw as Record<string, unknown>;
    const x = cells(found['x'], 0);
    const y = cells(found['y'], 0);
    if (x !== null && y !== null) out[id] = { x: Math.min(x, columns - 1), y };
  }
  return out;
}

function readFloat(value: unknown): FloatState | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (!isCardId(raw['id'])) return null;
  const shipped = floatSizeOf(raw['id']);
  const number = (key: string, fallback: number): number => {
    const found = raw[key];
    return typeof found === 'number' && Number.isFinite(found) ? found : fallback;
  };
  const outside = readScreenBox(raw['outside']);
  return {
    id: raw['id'],
    // Clamped on the way in as well as on the way out: a layout written by an
    // older build, or by a window that was a different shape, must not put a
    // card somewhere it cannot be dragged back from.
    ...inWorkspace(
      {
        x: number('x', 0.4),
        y: number('y', 0.3),
        w: number('w', shipped.w),
        h: number('h', shipped.h)
      },
      MIN_FLOAT
    ),
    // `opacity` is what this field was called when it meant the fill alpha
    // directly. Read so an arrangement made before the two-alpha model is not
    // silently thrown away; the value means the same end of the range.
    solidity: clamp(number('solidity', number('opacity', DEFAULT_FLOAT.solidity)), 0, 1),
    ...(raw['pinned'] === true ? { pinned: true } : {}),
    ...(outside === null ? {} : { outside })
  };
}

/**
 * What a stored settings block actually says, field by field.
 *
 * Parsed, not trusted: this comes out of `localStorage`, which an older build,
 * a hand edit or a half-written value can all have been through. A field that
 * is not the type it should be is **absent**, which means the card's own
 * default — the one answer that is never wrong.
 */
/**
 * The light and dark halves of a card's own palette, as far as they are still
 * real themes.
 *
 * An id this build no longer registers is dropped rather than kept: the card
 * falls back to following the client, which is the answer that is never wrong,
 * where a retained unknown id would be a setting somebody chose and then
 * watched do nothing.
 */
function readCardTheme(value: unknown): Partial<Record<Appearance, ThemeId>> | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const out: Partial<Record<Appearance, ThemeId>> = {};
  for (const appearance of ['light', 'dark'] as const) {
    const found = raw[appearance];
    if (isThemeId(found)) out[appearance] = found;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** A whole number of things, from `localStorage` where anything may have been. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** A card's own font families: a non-empty list of non-empty names. */
function isFontFamily(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((name) => typeof name === 'string' && name.trim().length > 0)
  );
}

function readSettings(value: unknown): Partial<Record<CardId, CardSettings>> {
  if (typeof value !== 'object' || value === null) return {};
  const out: Partial<Record<CardId, CardSettings>> = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isCardId(id)) continue;
    if (typeof raw !== 'object' || raw === null) continue;
    const found = raw as Record<string, unknown>;
    const theme = readCardTheme(found['theme']);
    const minutes = asWalkedMinutes(found['mapWalkedMinutes']);
    const settings: CardSettings = {
      ...(typeof found['autoHide'] === 'boolean' ? { autoHide: found['autoHide'] } : {}),
      ...(theme === null ? {} : { theme }),
      ...(isFontFamily(found['fontFamily']) ? { fontFamily: found['fontFamily'] } : {}),
      ...(isFontSize(found['fontSize']) ? { fontSize: found['fontSize'] } : {}),
      /*
       * Parsed, not trusted: this comes out of `localStorage`, where a build
       * from a fortnight ago and a hand-edited value both live. A word this
       * build cannot draw is dropped rather than carried through to a `switch`
       * with no case for it.
       */
      ...(typeof found['talkStamps'] === 'boolean' ? { talkStamps: found['talkStamps'] } : {}),
      ...(isTalkStamp(found['talkStamp']) ? { talkStamp: found['talkStamp'] } : {}),
      ...(isTalkLayout(found['talkLayout']) ? { talkLayout: found['talkLayout'] } : {}),
      ...(typeof found['talkChannels'] === 'boolean'
        ? { talkChannels: found['talkChannels'] }
        : {}),
      ...(typeof found['talkRemotes'] === 'boolean' ? { talkRemotes: found['talkRemotes'] } : {}),
      ...(typeof found['mapDensity'] === 'number' && Number.isFinite(found['mapDensity'])
        ? { mapDensity: Math.max(0, Math.min(1, found['mapDensity'])) }
        : {}),
      ...(isMapLegendLayout(found['mapLegend']) ? { mapLegend: found['mapLegend'] } : {}),
      ...(typeof found['mapWalked'] === 'boolean' ? { mapWalked: found['mapWalked'] } : {}),
      ...(minutes === null ? {} : { mapWalkedMinutes: minutes }),
      ...(isHexColour(found['mapWalkedColor']) ? { mapWalkedColor: found['mapWalkedColor'] } : {}),
      ...(isCount(found['findDays']) ? { findDays: found['findDays'] } : {}),
      ...((STATS_WINDOW_HOURS as readonly number[]).includes(found['statsHours'] as number)
        ? { statsHours: found['statsHours'] as number }
        : {}),
      ...(isStatsGraph(found['statsGraph']) ? { statsGraph: found['statsGraph'] } : {})
    };
    // A card whose whole block parsed to nothing is a card with nothing set.
    if (Object.keys(settings).length > 0) out[id] = settings;
  }
  return out;
}

/**
 * Fill in what a stored layout does not mention, and drop what is no longer a
 * card.
 *
 * Every card ends up in exactly one place. A card the stored layout has never
 * heard of — one this build just added — goes where the shipped arrangement
 * puts it rather than nowhere, because a card nobody can find is a card that
 * was never built.
 */
export function normalizeLayout(
  partial: Partial<CardLayout>,
  kind: LayoutKind = 'classic'
): CardLayout {
  const columns = cells(partial.columns, 1) ?? KEPT_COLUMNS;
  // The console's card is on the desktop's rail or floating, and put away in
  // the classic layout, whatever a stored or applied layout says.
  const desk = kind === 'desktop';
  const rail: CardId[] = [];
  const above: CardId[] = [];
  const below: CardId[] = [];
  const floats: FloatState[] = [];
  const away: CardId[] = [];
  const placed = new Set<CardId>();

  const take = (id: CardId): boolean => {
    if (placed.has(id)) return false;
    placed.add(id);
    return true;
  };

  // A fixed card's place is not the layout's to keep (`FIXED_ABOVE`): it is
  // read out of every other list, and the fill below docks it above.
  const movable = (id: unknown): id is CardId => isCardId(id) && !staysPut(id);
  const standing = (id: unknown): id is CardId =>
    movable(id) || (desk && isCardId(id) && isConsoleCard(id));
  for (const id of partial.rail ?? []) if (standing(id) && take(id)) rail.push(id);
  for (const id of partial.above ?? [])
    if (isCardId(id) && !isConsoleCard(id) && take(id)) above.push(id);
  for (const id of partial.below ?? []) if (movable(id) && take(id)) below.push(id);
  for (const entry of partial.floats ?? []) {
    const parsed = readFloat(entry);
    // Never the console in a window of its own: the terminal does not move documents.
    const kept = parsed && isConsoleCard(parsed.id) ? { ...parsed, outside: undefined } : parsed;
    if (kept && standing(kept.id) && take(kept.id)) floats.push(kept);
  }
  for (const id of partial.away ?? []) if (movable(id) && take(id)) away.push(id);

  // Anything this build knows about that the stored layout did not.
  for (const id of IDS) {
    if (placed.has(id)) continue;
    const float = DEFAULT_FLOATS.find((entry) => entry.id === id);
    if (isConsoleCard(id)) (desk ? rail : away).push(id);
    else if (isFixedCard(id)) above.push(id);
    else if (float) floats.push({ ...float });
    else if (DEFAULT_AWAY.includes(id)) away.push(id);
    else rail.push(id);
  }

  // A card the player has not arranged goes in the order the shipped
  // arrangement reads, top row first, after the cards they have. Cards the
  // player has actually arranged keep the order they were arranged in,
  // because they were already in `partial.rail`.
  const arranged = new Set(partial.rail ?? []);
  const ordered = [
    ...rail.filter((id) => arranged.has(id)),
    ...inPreferredOrder(rail.filter((id) => !arranged.has(id)))
  ];

  /*
   * Settings are keyed by card rather than positioned, so nothing has to be
   * placed — only parsed. It happens here rather than in `parse` because this
   * is the one funnel every stored layout comes through, and a second entry
   * point that skipped the parsing would be a stored value nothing had checked.
   * Idempotent, so `reset` handing back already-parsed settings costs nothing.
   */
  return {
    rail: ordered,
    above,
    below,
    floats,
    away,
    settings: readSettings(partial.settings),
    sizes: readSizes(partial.sizes, columns),
    spots: readSpots(partial.spots, ordered, columns),
    rolled: readRolled(partial.rolled).filter((id) => !staysPut(id)),
    columns,
    cellsPerRow: CELLS_PER_ROW
  };
}

/**
 * A stored layout, and the key its stored value is kept under when it was in
 * an older shape: before the grid, before a place kept its rail's width, or in
 * cells a whole row tall.
 */
interface Parsed {
  layout: CardLayout;
  migrated: 'before-grid' | 'before-columns' | 'before-half-cells' | 'before-toolbar' | null;
}

/**
 * A layout written as JSON, read field by field: what is kept for a character
 * and what a card layout file holds. Lists that are not lists are left to the
 * shipped arrangement; `normalizeLayout` reads the rest and drops what is not
 * what it should be.
 */
export function layoutOf(
  written: Readonly<Record<string, unknown>>,
  kind: LayoutKind = 'classic'
): CardLayout {
  const raw = withCellsPerRow(written);
  return normalizeLayout(
    {
      rail: Array.isArray(raw['rail']) ? (raw['rail'] as CardId[]) : undefined,
      above: Array.isArray(raw['above']) ? (raw['above'] as CardId[]) : undefined,
      below: Array.isArray(raw['below']) ? (raw['below'] as CardId[]) : undefined,
      floats: Array.isArray(raw['floats']) ? (raw['floats'] as FloatState[]) : undefined,
      away: Array.isArray(raw['away']) ? (raw['away'] as CardId[]) : undefined,
      // Cast like the lists above it: `normalizeLayout` is what actually reads
      // this, field by field, and drops whatever is not what it should be.
      settings: raw['settings'] as CardLayout['settings'],
      /*
       * Read back as they are written: `heights`, their forerunner, was once
       * written by `store` and never read here, so a card dragged taller came
       * back at its shipped height on the next launch.
       */
      sizes: raw['sizes'] as CardLayout['sizes'],
      spots: raw['spots'] as CardLayout['spots'],
      columns: raw['columns'] as number,
      rolled: Array.isArray(raw['rolled']) ? (raw['rolled'] as CardId[]) : undefined
    },
    kind
  );
}

function parse(stored: string | null, measure: () => RailMeasure, kind: LayoutKind): Parsed | null {
  if (stored === null) return null;
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value !== 'object' || value === null) return null;
    const gridded = withGridSizes(value as Record<string, unknown>, measure);
    const raw = withRailColumns(gridded);
    const layout = layoutOf(raw, kind);
    const migrated =
      gridded !== value
        ? 'before-grid'
        : raw !== gridded
          ? 'before-columns'
          : cellScale(raw) !== 1
            ? 'before-half-cells'
            : keepsFixedCards(raw)
              ? null
              : 'before-toolbar';
    return { layout, migrated };
  } catch {
    return null;
  }
}

/**
 * The rail as laid out, for converting a stored fraction of it: the rail
 * when there is one, else the window it fills.
 */
function measureRail(): RailMeasure {
  return {
    rail: document.querySelector<HTMLElement>('.rail')?.clientHeight ?? window.innerHeight,
    row: gridCell(document.documentElement) * CELLS_PER_ROW,
    gap: gridGap(document.documentElement)
  };
}

/**
 * Writes a migrated layout back under its own key, with what it replaced kept
 * beside it under `kept`, as a config file is backed up before it is migrated
 * (todo 09). Refused storage leaves the migration to the next read; the
 * arrangement still applies.
 */
function keepMigrated(
  key: string,
  kept: NonNullable<Parsed['migrated']>,
  before: string,
  layout: CardLayout
): void {
  try {
    window.localStorage.setItem(`${key}.${kept}`, before);
    window.localStorage.setItem(key, JSON.stringify(layout));
  } catch {
    /* storage refused */
  }
}

/**
 * How a character's rail is arranged, remembered.
 *
 * Per character, not per client: a healer watches different things from a
 * warrior, and someone running four of them wants each rail to be about the one
 * it belongs to. The key is the session id, which is the profile's filename, so
 * the arrangement follows the character rather than the tab it happens to be in.
 *
 * Stored in `localStorage` rather than the options file on purpose — this is a
 * preference someone changes by dragging, and writing it back into a file full
 * of their own comments would mean the client fighting them for it. Same
 * reasoning as density and theme.
 */
/**
 * Where a character's arrangement of each kind of layout is kept. The card
 * desktop keeps its own, so the classic one is never rewritten by it.
 */
export function layoutKey(session: SessionId, kind: LayoutKind): string {
  return kind === 'desktop' ? `mudengine.desktop.${session}` : `mudengine.layout.${session}`;
}

/** A character's kept arrangement of a kind, parsed; null where none is kept. Storage only. */
export function storedLayout(session: SessionId, kind: LayoutKind): CardLayout | null {
  try {
    // Through `parse`, so a layout kept in an older shape is read as `read` reads it.
    const stored = window.localStorage.getItem(layoutKey(session, kind));
    return parse(stored, measureRail, kind)?.layout ?? null;
  } catch {
    return null;
  }
}

export function useCardLayout(
  session: SessionId,
  kind: LayoutKind = 'classic',
  /** The arrangement for a kind with none kept yet: the desktop made from the classic one. Storage only. */
  fresh?: () => CardLayout
): CardLayoutApi {
  const key = layoutKey(session, kind);
  // What the same character's cards were stored under before a layout was a
  // thing worth keeping. Read once, so someone who had put two cards away does
  // not get them back on the next launch.
  const legacyKey = `mudengine.cards.${session}`;

  const read = useCallback((): CardLayout => {
    try {
      const stored = window.localStorage.getItem(key);
      const found = parse(stored, measureRail, kind);
      if (found?.migrated && stored !== null) {
        keepMigrated(key, found.migrated, stored, found.layout);
      }
      if (found) return found.layout;
      if (kind === 'desktop') return fresh?.() ?? normalizeLayout({}, kind);
      const legacy: unknown = JSON.parse(window.localStorage.getItem(legacyKey) ?? 'null');
      if (Array.isArray(legacy)) return normalizeLayout({ away: legacy as CardId[] });
      return normalizeLayout({});
    } catch {
      // Private mode, storage disabled, or a value written by an older build.
      return normalizeLayout({}, kind);
    }
  }, [key, kind, legacyKey, fresh]);

  const [kept, setKept] = useState(() => ({ key, layout: read() }));
  /*
   * Switching character switches instrument, in the render that switches. From
   * an effect, one render drew the new character with the last one's
   * arrangement, and a card that one had in a window of its own was opened as
   * a window for the other.
   */
  let layout = kept.layout;
  if (kept.key !== key) {
    layout = read();
    setKept({ key, layout });
  }

  const store = useCallback(
    (next: CardLayout) => {
      setKept({ key, layout: next });
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // The arrangement still applies for as long as the window is open.
      }
    },
    [key]
  );

  const api = useMemo<CardLayoutApi>(() => {
    const patchFloat = (id: CardId, change: Partial<FloatState>): void => {
      const found = layout.floats.find((entry) => entry.id === id);
      if (!found) return;
      store({
        ...layout,
        floats: layout.floats.map((entry) => (entry.id === id ? { ...entry, ...change } : entry))
      });
    };

    return {
      ...layout,
      session,
      isShown: (id) => !layout.away.includes(id),
      floatOf: (id) => layout.floats.find((entry) => entry.id === id),
      hide: (id) => {
        if (staysPut(id)) return;
        const base = without(layout, id);
        store({ ...base, away: [...base.away, id] });
      },
      show: (id) => {
        if (!layout.away.includes(id) || isConsoleCard(id)) return;
        store(onRail(layout, id));
      },
      dock: (id, strip, index) => {
        if (staysPut(id)) return;
        const next = docked(layout, id, strip, index);
        // A drop back into its own gap moves nothing and writes nothing.
        if (next !== layout) store(next);
      },
      placeOnRail: (id, box, drawn, rail) => {
        if (isFixedCard(id) || (isConsoleCard(id) && kind === 'classic')) return;
        const next = placed(layout, id, box, drawn, rail);
        if (next !== layout) store(next);
      },
      dockOnRail: (id) => {
        const found = layout.floats.find((entry) => entry.id === id);
        if (isFixedCard(id) || found === undefined || found.outside !== undefined) return;
        // Recorded before it is stored, as every change a person makes is.
        window.mudengine.cardSettings(session, id, DOCKED_ON_RAIL);
        const docked = onRail(layout, id);
        if (!isConsoleCard(id)) {
          store(docked);
          return;
        }
        // The console comes down in the top row under where it floated, never
        // under every card; the cards it lands on move down off it.
        const size = layout.sizes[id] ?? preferredSize(id, layout.columns);
        const { x, y } = keptInside(
          { x: Math.round(found.x * layout.columns), y: 0, ...size },
          layout.columns
        );
        store({ ...docked, spots: { ...docked.spots, [id]: { x, y } } });
      },
      placeAll: (boxes, rail) => {
        let next = layout;
        for (const [id, box] of boxes) {
          if (layout.rail.includes(id)) next = placed(next, id, box, boxes, rail);
        }
        if (next !== layout) store(next);
      },
      restoreRail: (kept) => store(restoredRail(layout, kept)),
      apply: (saved) => {
        const next = normalizeLayout(
          { ...saved, settings: saved.settings ?? layout.settings },
          kind
        );
        // Recorded before it is stored, card by card, as `setSettings` records one.
        for (const [id, change] of settingsChanges(layout.settings, next.settings)) {
          window.mudengine.cardSettings(session, id, describeCardChange(change));
        }
        store(next);
      },
      laneOf: (id) =>
        layout.rail.includes(id)
          ? 'rail'
          : layout.above.includes(id)
            ? 'above'
            : layout.below.includes(id)
              ? 'below'
              : undefined,
      lift: (id, at, size) => {
        if (isFixedCard(id) || (isConsoleCard(id) && kind === 'classic')) return;
        const existing = layout.floats.find((entry) => entry.id === id);
        const base = without(layout, id);
        store({ ...base, floats: [...base.floats, lifted(id, existing, at, size)] });
      },
      moveFloat: (id, at) => {
        const found = layout.floats.find((entry) => entry.id === id);
        if (found) patchFloat(id, inWorkspace({ ...found, ...at }, MIN_FLOAT));
      },
      sizeFloat: (id, box) => patchFloat(id, inWorkspace(box, MIN_FLOAT)),
      setSolidity: (id, solidity) => patchFloat(id, { solidity: clamp(solidity, 0, 1) }),
      pin: (id, pinned) => patchFloat(id, pinned ? { pinned: true } : { pinned: undefined }),
      popOut: (id, box, back) => {
        if (isFixedCard(id)) return;
        if (isConsoleCard(id)) {
          // The terminal never moves to another document: said, and nothing moves.
          window.mudengine.cardSettings(session, id, CONSOLE_STAYS);
          return;
        }
        const outside = screenBox(box);
        // Recorded before it is stored, as every change a person makes is.
        window.mudengine.cardSettings(session, id, describeOutside(outside));
        const existing = layout.floats.find((entry) => entry.id === id);
        const size = existing ?? floatSizeOf(id);
        const at = back ?? existing ?? centredFloat(size);
        const base = without(layout, id);
        store({ ...base, floats: [...base.floats, { ...lifted(id, existing, at), outside }] });
      },
      moveOutside: (id, box) => {
        const found = layout.floats.find((entry) => entry.id === id);
        const outside = screenBox(box);
        if (found?.outside === undefined || sameJson(found.outside, outside)) return;
        patchFloat(id, { outside });
      },
      bringIn: (id, why = 'closed') => {
        if (layout.floats.find((entry) => entry.id === id)?.outside === undefined) return;
        window.mudengine.cardSettings(session, id, describeOutside(why));
        patchFloat(id, { outside: undefined });
      },
      settingsOf: (id) => layout.settings[id] ?? NO_CARD_SETTINGS,
      setSettings: (id, change) => {
        // Recorded before it is stored, as every change a person makes is.
        window.mudengine.cardSettings(session, id, describeCardChange(change));
        const merged: CardSettings = { ...(layout.settings[id] ?? {}), ...change };
        // A field cleared back to the card's own default leaves no key behind,
        // and a card with nothing set leaves no block behind — so what is on
        // disk is what somebody actually chose, and a default that changes in
        // a later build reaches them.
        for (const key of Object.keys(merged) as Array<keyof CardSettings>) {
          if (merged[key] === undefined) delete merged[key];
        }
        const next = { ...layout.settings };
        if (Object.keys(merged).length > 0) next[id] = merged;
        else delete next[id];
        store({ ...layout, settings: next });
      },
      raise: (id) => {
        const next = raised(layout.floats, id);
        if (next !== layout.floats) store({ ...layout, floats: [...next] });
      },
      isRolled: (id) => layout.rolled.includes(id),
      roll: (id, rolled) => {
        // Asking for the state it is already in writes nothing: every write is
        // a `localStorage` round trip and a new layout object, which rebuilds
        // every card's chrome.
        if (staysPut(id) || layout.rolled.includes(id) === rolled) return;
        store({
          ...layout,
          rolled: rolled ? [...layout.rolled, id] : layout.rolled.filter((entry) => entry !== id)
        });
      },
      /*
       * The *arrangement* goes back to how it ships; what is set on each card
       * stays. This is reached for by somebody who has dragged the rail into a
       * corner, and throwing away a theme and an auto-hide choice along with
       * the mess would make it a control nobody dares press.
       */
      // The desktop goes back to how it was first made, from the classic arrangement.
      reset: () =>
        store(
          kind === 'desktop'
            ? { ...(fresh?.() ?? normalizeLayout({}, kind)), settings: layout.settings }
            : normalizeLayout({ settings: layout.settings })
        )
    };
  }, [layout, store, session, kind, fresh]);

  return api;
}
