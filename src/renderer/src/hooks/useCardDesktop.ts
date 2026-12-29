/**
 * The card desktop's switch and its measurements (user, 2026-12-08): which
 * layout this window draws, recorded before it changes; where the desktop is
 * first drawn from, measured off the classic layout when the switch is
 * pressed and kept; and the smallest box each card may have, the console's
 * worked out from its terminal. See `mudengine-ui` › `parts/cards.md`,
 * *The card desktop*.
 */
import { useCallback, useMemo, useState } from 'react';

import type { CardsSide } from '@shared/config';
import type { IpcApi, SessionId } from '@shared/ipc';
import type { TerminalSize } from '@shared/types';
import { oneOf } from '@shared/values';

import {
  consoleLeast,
  CONSOLE_FLOOR_ROWS,
  type CardFloor,
  type DesktopStart,
  type FloatFloor
} from '../lib/cardDesktop';
import { isConsoleCard, LAYOUT_KINDS, LEAST_CARD, type LayoutKind } from '../lib/cards';
import { focusedPane } from '../lib/consoleWidth';
import { cellScale } from '../lib/layoutMigration';
import { CELLS_PER_ROW, type GridSize } from '../lib/railGrid';
import { CONSOLE_COLUMNS } from '../lib/splitter';
import { readStored, writeStored } from '../lib/storage';
import { gridCell, gridGap } from './useRailGrid';

const KIND_KEY = 'mudengine.layout.kind';
/** Where the desktop was first measured from, kept so a later one is made from storage alone. */
const START_KEY = 'mudengine.desktop.start';
/** The activity log's name for the switch, as the game view's is `game view`. */
const RECORDED_AS = 'card desktop';

export interface CardDesktop {
  kind: LayoutKind;
  /** Change the kind this window draws, recorded first. */
  choose(kind: LayoutKind, prepare?: () => void): void;
  /**
   * Where the desktop is first drawn from, measured off the classic layout
   * on screen and kept; null while it is not on screen. Only from an event:
   * it measures.
   */
  measureStart(): DesktopStart | null;
  /** The start last measured, from storage; null before the desktop was first turned on. */
  keptStart(): DesktopStart | null;
  /** The smallest box a card may have on the grid, in cells, measured when asked. */
  least: CardFloor;
  /** The same as fractions of the workspace, for a float. */
  floatLeast: FloatFloor;
  /** Whether the console's terminal, on the desktop, reports fewer than 80 columns or 25 rows. */
  short: boolean;
}

/** A start read back from storage, or null for anything that is not one. */
function asStart(value: string): DesktopStart | null {
  try {
    const raw = JSON.parse(value) as Partial<DesktopStart> & Record<string, unknown>;
    const whole = (n: unknown): n is number =>
      typeof n === 'number' && Number.isInteger(n) && n > 0;
    if (!whole(raw.columns) || !whole(raw.console?.w) || !whole(raw.console?.h)) return null;
    if (raw.railSide !== 'left' && raw.railSide !== 'right') return null;
    const scale = cellScale(raw);
    return {
      columns: raw.columns * scale,
      console: { w: raw.console.w * scale, h: raw.console.h * scale },
      railSide: raw.railSide
    };
  } catch {
    return null;
  }
}

/** The console card's box in grid cells, as drawn; null when it is not drawn. */
function consoleCells(): GridSize | null {
  const card = document.querySelector('.card[data-card="console"]')?.getBoundingClientRect();
  const root = document.documentElement;
  const cell = gridCell(root);
  if (!card || !(cell > 0)) return null;
  const gap = gridGap(root);
  return { w: Math.round((card.width + gap) / cell), h: Math.round((card.height + gap) / cell) };
}

/** The console's floor from the console card and its focused terminal, or null where either is missing. */
function measuredConsole(): GridSize | null {
  const card = document.querySelector('.card[data-card="console"]');
  const layers = document.querySelector('.workspace > .terminal-stack .terminal-layers');
  const pane = focusedPane();
  const term = pane?.querySelector<HTMLElement>('.xterm');
  const screen = pane?.querySelector('.xterm-screen');
  const cols = Number(term?.dataset['cols']);
  const rows = Number(term?.dataset['rows']);
  if (!card || !layers || !pane || !screen || !(cols > 0) || !(rows > 0)) return null;
  const root = document.documentElement;
  const cell = gridCell(root);
  if (!(cell > 0)) return null;
  // The screen and its counts change together at a fit, so their ratio is the cell.
  const drawn = screen.getBoundingClientRect();
  const box = card.getBoundingClientRect();
  const inner = layers.getBoundingClientRect();
  const one = pane.getBoundingClientRect();
  // Panes share the layers' box equally (`--panes`), so its size over one pane's counts them.
  return consoleLeast({
    cell: { w: drawn.width / cols, h: drawn.height / rows },
    box: { w: box.width, h: box.height },
    cols,
    rows,
    panes: {
      across: Math.max(1, Math.round(inner.width / one.width)),
      down: Math.max(1, Math.round(inner.height / one.height))
    },
    grid: { cell, gap: gridGap(root) }
  });
}

export function useCardDesktop(
  api: Pick<IpcApi, 'cardSettings'>,
  session: SessionId,
  railSide: CardsSide,
  /** The shown terminal's size as last reported. */
  shown: TerminalSize
): CardDesktop {
  const [kind, setKind] = useState<LayoutKind>(() =>
    readStored(
      KIND_KEY,
      (stored) => oneOf(stored, LAYOUT_KINDS, 'classic'),
      () => 'classic'
    )
  );

  const choose = useCallback(
    (next: LayoutKind, prepare?: () => void) => {
      if (next === kind) return;
      // Recorded before anything changes, as every switch a person throws is.
      api.cardSettings(session, RECORDED_AS, next === 'desktop' ? 'on' : 'off');
      prepare?.();
      writeStored(KIND_KEY, next);
      setKind(next);
    },
    [api, kind, session]
  );

  const keptStart = useCallback(() => readStored(START_KEY, asStart, () => null), []);

  const measureStart = useCallback((): DesktopStart | null => {
    // Off the classic layout only: on the desktop the rail already spans the console's track.
    if (kind !== 'classic') return null;
    const stack = document.querySelector('.workspace > .terminal-stack');
    const rail = document.querySelector('.workspace > .rail');
    const root = document.documentElement;
    const cell = gridCell(root);
    if (!stack || !(cell > 0)) return null;
    const track = stack.getBoundingClientRect();
    if (track.width === 0 || track.height === 0) return null;
    const gap = gridGap(root);
    // The rows in view under the rail's head, so the console's card, heading
    // and handles included, is all on screen when the desktop first draws.
    const head = rail?.querySelector('.card-rail-head')?.getBoundingClientRect().height ?? 0;
    // A card's heading and edges around its body, read off a card on the rail,
    // so the console's card holds the columns the track held.
    const card = rail?.querySelector('.rail-cell > .card');
    const body = card?.querySelector(':scope > .body');
    const chrome =
      card && body ? card.getBoundingClientRect().width - body.getBoundingClientRect().width : 0;
    const start: DesktopStart = {
      columns: Math.floor((track.width + (rail?.getBoundingClientRect().width ?? 0)) / cell),
      console: {
        w: Math.ceil((track.width + chrome + gap) / cell),
        h: Math.floor((track.height - head - gap) / cell)
      },
      railSide
    };
    writeStored(START_KEY, JSON.stringify({ ...start, cellsPerRow: CELLS_PER_ROW }));
    return start;
  }, [kind, railSide]);

  /*
   * A new function whenever the terminal reports a new size, so what keeps
   * the console at its floor looks again once a fit has landed: the screen
   * and its counts are only consistent after one. Unmeasured, the console's
   * floor is the box it has, so it is never shrunk on a guess.
   */
  const { cols, rows } = shown;
  const least = useCallback<CardFloor>(
    (id) => {
      if (!isConsoleCard(id)) return LEAST_CARD;
      return (cols > 0 && rows > 0 ? measuredConsole() : null) ?? consoleCells() ?? LEAST_CARD;
    },
    [cols, rows]
  );

  const floatLeast = useCallback<FloatFloor>(
    (id, workspace) => {
      const cells = least(id);
      const cell = gridCell(document.documentElement);
      return {
        w: workspace.width > 0 ? (cells.w * cell) / workspace.width : 0,
        h: workspace.height > 0 ? (cells.h * cell) / workspace.height : 0
      };
    },
    [least]
  );

  // A size of nothing is a terminal not yet fitted, not a short one.
  const short =
    kind === 'desktop' &&
    cols > 0 &&
    rows > 0 &&
    (cols < CONSOLE_COLUMNS || rows < CONSOLE_FLOOR_ROWS);

  return useMemo(
    () => ({ kind, choose, measureStart, keptStart, least, floatLeast, short }),
    [kind, choose, measureStart, keptStart, least, floatLeast, short]
  );
}
