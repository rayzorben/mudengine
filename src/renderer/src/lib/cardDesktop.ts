/**
 * The card desktop (user, 2026-12-08): the card rail fills the window and the
 * console is a card on it. Pure: the console's floor in grid cells, and the
 * first desktop arrangement, made from the classic one. See `mudengine-ui` ›
 * `parts/cards.md`, *The card desktop*.
 */
import type { CardsSide } from '@shared/config';

import { isConsoleCard, type CardId, type CardLayout } from './cards';
import { onRail } from './railCards';
import { arrange, scaled, type GridBox, type GridSize, type GridSpot } from './railGrid';
import { CONSOLE_COLUMNS } from './splitter';

/** The fewest rows the console card is drawn with, as a terminal is sized by default. */
export const CONSOLE_FLOOR_ROWS = 25;

/** The smallest box a card may be given on the grid, in cells, measured when asked. */
export type CardFloor = (id: CardId) => GridSize;

/** The smallest a float may be made, in fractions of the workspace it is measured against. */
export type FloatFloor = (
  id: CardId,
  workspace: { width: number; height: number }
) => { w: number; h: number };

/**
 * What the console's floor is worked out from, in px but the counts: the
 * console card's box and what its terminal fitted into it. Only true once the
 * terminal has fitted that box, so it is read when a fit is reported or a
 * gesture starts, never straight after the box changed.
 */
export interface ConsoleMeasure {
  /** One character cell of the terminal as drawn. */
  cell: { w: number; h: number };
  /** The console card's box. */
  box: { w: number; h: number };
  /** The columns and rows each pane has in that box. */
  cols: number;
  rows: number;
  /** The panes side by side and one above another: each holds the floor. */
  panes: { across: number; down: number };
  /** The rail's grid: a cell and the gap a card's box leaves. */
  grid: { cell: number; gap: number };
}

/**
 * The smallest box, in grid cells, that holds 80 columns by 25 rows in each
 * pane: the box less the columns and rows it has beyond those, or more by
 * the ones it is short of. Whatever else the card holds stays as it is.
 */
export function consoleLeast(m: ConsoleMeasure): GridSize {
  const cells = (px: number): number => Math.ceil((px + m.grid.gap) / m.grid.cell);
  return {
    w: cells(m.box.w - m.panes.across * (m.cols - CONSOLE_COLUMNS) * m.cell.w),
    h: cells(m.box.h - m.panes.down * (m.rows - CONSOLE_FLOOR_ROWS) * m.cell.h)
  };
}

/** Where the desktop is made from: its width in cells, the console's box, and which side the rail was on. */
export interface DesktopStart {
  columns: number;
  console: GridSize;
  railSide: CardsSide;
}

/**
 * The first desktop arrangement for a character: the console where it stood
 * beside the rail, at the size it was drawn, and every rail card where the
 * classic rail drew it, in proportion to the cells left beside the console.
 * Every rail card is written down where it stands, so nothing moves the first
 * time the desktop is drawn.
 */
export function desktopFrom(classic: CardLayout, start: DesktopStart): CardLayout {
  const held = {
    w: Math.min(start.console.w, start.columns),
    h: Math.max(1, start.console.h)
  };
  const left = Math.max(1, start.columns - held.w);
  const railCards = classic.rail.filter((id) => !isConsoleCard(id));
  const drawn = onRail(railCards, classic, classic.columns);
  const boxes = arrange(drawn.cards, drawn.width.columns);
  // The console stands on the side the console track was on.
  const consoleX = start.railSide === 'right' ? 0 : left;
  const shift = start.railSide === 'right' ? held.w : 0;
  const spots: Partial<Record<CardId, GridSpot>> = { console: { x: consoleX, y: 0 } };
  const sizes: Partial<Record<CardId, GridSize>> = { console: held };
  for (const [id, box] of boxes) {
    const at: GridBox = scaled(box, drawn.width.columns, { columns: left, stacked: false });
    spots[id] = { x: at.x + shift, y: at.y };
    sizes[id] = { w: at.w, h: at.h };
  }
  return {
    ...classic,
    rail: ['console', ...railCards],
    away: classic.away.filter((id) => !isConsoleCard(id)),
    rolled: classic.rolled.filter((id) => !isConsoleCard(id)),
    spots,
    sizes,
    columns: start.columns
  };
}
