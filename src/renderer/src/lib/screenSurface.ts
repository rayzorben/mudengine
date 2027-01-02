/**
 * A terminal's screen as parsed, for what the client draws around the realm's
 * text (`typedLineDraw`). Read it at the writer's `settled` moment, when the
 * buffer answers for what is on screen.
 */

import type { Terminal } from '@xterm/xterm';

/** The part of a terminal the client reads and writes: the screen as parsed. */
export interface ScreenSurface {
  readonly rows: number;
  readonly columns: number;
  /** Cursor row and column on the screen, from 0. */
  readonly cursorY: number;
  readonly cursorX: number;
  /** Buffer lines above the screen's top row. */
  readonly baseY: number;
  /** Whether screen row `y` has any text on it. */
  drawn(y: number): boolean;
  write(bytes: string): void;
}

/** A terminal's active screen as parsed, read when asked; writes go straight to it. */
export function terminalSurface(term: Terminal): ScreenSurface {
  const buffer = term.buffer.active;
  return {
    rows: term.rows,
    columns: term.cols,
    cursorY: buffer.cursorY,
    cursorX: buffer.cursorX,
    baseY: buffer.baseY,
    drawn: (y) =>
      (buffer
        .getLine(buffer.baseY + y)
        ?.translateToString(true)
        .trim() ?? '') !== '',
    write: (bytes) => term.write(bytes)
  };
}

/**
 * The lowest drawn row under the cursor, or null when the cursor is below all
 * of it. A row there is a screen the server draws with the cursor, as
 * Paradigm's `train stats` is.
 */
export function drawnBelow(surface: ScreenSurface): number | null {
  for (let y = surface.rows - 1; y > surface.cursorY; y -= 1) {
    if (surface.drawn(y)) return y;
  }
  return null;
}
