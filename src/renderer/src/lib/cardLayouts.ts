/**
 * Named card layouts: where every card is and what is set on each, saved
 * under a name to put back with one click from the rail head's Layout panel,
 * and written to a file and read back from one. Pure;
 * `hooks/useNamedLayouts.ts` keeps the list and reads a stored or loaded
 * layout through `layoutOf`. See `mudengine-ui` › `parts/cards.md`, *Named
 * card layouts*.
 */
import { layoutFileValue, LAYOUT_FILE_KIND } from '@shared/cardLayoutFile';
import { isRecord } from '@shared/values';

import type { AutoLayoutApi, CardArrangement, CardId, CardLayout, SavedLayout } from './cards';
import { preferredSize } from './railCards';

/** One saved layout. The name is what the player typed, trimmed; it is the layout's identity. */
export interface NamedLayout {
  name: string;
  layout: SavedLayout;
}

/** The longest name kept; a longer one is cut there. */
export const LAYOUT_NAME_MAX = 40;

/** A name as kept: trimmed, inner runs of space made one, cut to `LAYOUT_NAME_MAX`; null when nothing is left. */
export function layoutName(typed: string): string | null {
  const name = typed.trim().replace(/\s+/g, ' ').slice(0, LAYOUT_NAME_MAX).trim();
  return name.length > 0 ? name : null;
}

/** Where every card is in `layout`, without what is set on each. */
export function arrangementOf(layout: SavedLayout): CardArrangement {
  const { rail, above, below, floats, away, sizes, spots, columns, cellsPerRow, rolled } = layout;
  return { rail, above, below, floats, away, sizes, spots, columns, cellsPerRow, rolled };
}

/** What a named layout keeps of `layout`: where every card is and what is set on each. */
export function savedOf(layout: CardLayout): CardLayout {
  return { ...arrangementOf(layout), settings: layout.settings };
}

/** A value as JSON with every object's keys sorted, so two equal layouts compare equal whatever order they were written in. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, field]) => field !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries.map(([key, field]) => [key, canonical(field)]));
}

/**
 * A key that is the same for two layouts exactly when every card is in the
 * same place and, where the layout keeps settings, set the same.
 */
export function layoutKey(layout: SavedLayout): string {
  const kept = arrangementOf(layout);
  return JSON.stringify(
    canonical(layout.settings === undefined ? kept : { ...kept, settings: layout.settings })
  );
}

/**
 * The saved layout the cards stand in now, if one matches; the first by list
 * order. A layout that keeps no settings matches on where the cards are.
 */
export function shownLayout(layouts: readonly NamedLayout[], current: CardLayout): string | null {
  const whole = layoutKey(current);
  const placed = layoutKey(arrangementOf(current));
  return (
    layouts.find(
      (entry) => layoutKey(entry.layout) === (entry.layout.settings === undefined ? placed : whole)
    )?.name ?? null
  );
}

/** A saved layout's rail drawn small: each placed card as fractions of the rail's width and height. */
export interface LayoutThumbnail {
  cards: { id: CardId; x: number; y: number; w: number; h: number }[];
}

/**
 * The rail cards of `layout` that have a spot, each at its kept size or the
 * size it is preferred at, scaled into a box one wide and one high. A card
 * with no spot is left out: where it lands is only known on a drawn rail.
 */
export function thumbnailOf(layout: SavedLayout): LayoutThumbnail {
  const { columns } = layout;
  const placed = layout.rail.flatMap((id) => {
    const spot = layout.spots[id];
    if (spot === undefined || !(columns > 0)) return [];
    return [{ id, ...spot, ...(layout.sizes[id] ?? preferredSize(id, columns)) }];
  });
  const rows = Math.max(1, ...placed.map((box) => box.y + box.h));
  return {
    cards: placed.map(({ id, x, y, w, h }) => ({
      id,
      x: x / columns,
      y: y / rows,
      w: w / columns,
      h: h / rows
    }))
  };
}

/** The list with `entry` saved: in the place of one with its name, else at the end. */
export function withLayout(layouts: readonly NamedLayout[], entry: NamedLayout): NamedLayout[] {
  const at = layouts.findIndex((saved) => saved.name === entry.name);
  return at < 0
    ? [...layouts, entry]
    : layouts.map((saved, index) => (index === at ? entry : saved));
}

/** The list without the layout called `name`. */
export function withoutLayout(layouts: readonly NamedLayout[], name: string): NamedLayout[] {
  return layouts.filter((saved) => saved.name !== name);
}

/** The text of a card layout file. */
export function layoutFileText(entry: NamedLayout): string {
  return `${JSON.stringify({ kind: LAYOUT_FILE_KIND, name: entry.name, layout: entry.layout }, null, 2)}\n`;
}

/** A saved layout before its arrangement is read: the name, and the layout as written. */
export interface WrittenLayout {
  name: string;
  layout: Readonly<Record<string, unknown>>;
}

/** One entry as stored or written to a file: a name and an object; null for anything else. */
export function writtenLayout(value: unknown): WrittenLayout | null {
  if (!isRecord(value) || typeof value['name'] !== 'string' || !isRecord(value['layout'])) {
    return null;
  }
  const name = layoutName(value['name']);
  return name === null ? null : { name, layout: value['layout'] };
}

/** A card layout file's text, read as far as its name and layout; null for anything that is not one. */
export function writtenLayoutFile(text: string): WrittenLayout | null {
  const value = layoutFileValue(text);
  return value === null ? null : writtenLayout(value);
}

/** The saved layouts, and the shown character's cards put where one has them. */
export interface NamedLayoutsApi {
  layouts: readonly NamedLayout[];
  /** The saved layout the shown character's cards stand in now; null when none matches. */
  shown: string | null;
  /** Save where the cards are now and what is set on each under `name`; the same name replaces it. */
  save(name: string): void;
  /** Put the cards where the layout called `name` has them, set as it has them. */
  apply(name: string): void;
  /** Keep `entry` in the list and put it on: a layout loaded from a file. */
  adopt(entry: NamedLayout): void;
  remove(name: string): void;
}

/** What a file action did; null when the picker was dismissed. */
export type LayoutFileOutcome =
  | { kind: 'saved'; file: string }
  | { kind: 'loaded'; name: string }
  | { kind: 'refused'; error: string };

/** Card layouts to and from a file. */
export interface LayoutFilesApi {
  /** Write a saved layout to a file the player picks. */
  save(entry: NamedLayout): Promise<LayoutFileOutcome | null>;
  /** Write where the cards are now and what is set on each, under `name`. */
  saveShown(name: string): Promise<LayoutFileOutcome | null>;
  /** Read a file the player picks, keep it and put the cards where it has them. */
  load(): Promise<LayoutFileOutcome | null>;
}

/** Everything the rail head and the palette do to the whole rail: auto layout, the saved layouts, and their files. */
export interface RailLayoutsApi {
  auto: AutoLayoutApi;
  named: NamedLayoutsApi;
  files: LayoutFilesApi;
}
