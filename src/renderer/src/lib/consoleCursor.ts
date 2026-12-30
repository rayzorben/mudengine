/**
 * The console's cursor: it blinks once a second and is green in the off-round
 * (Ray, 2026-12-30). xterm's WebGL drawing blinks at a fixed 0.6 s on and
 * 0.6 s off, and holds the cursor lit each time a line arrives, so in a fight
 * it hardly blinked. xterm offers no setting for either: its blinker is
 * stopped here and its lit flag set on this clock. An xterm without that
 * blinker blinks its own way. The DOM drawing already blinks once a second.
 * See `mudengine-ui` › parts/console.md › *The cursor blinks once a second*.
 */
import type { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';

import type { TerminalPalette } from '@shared/themes';

/** Lit this long, then dark this long: one blink a second. */
const HALF_BLINK_MS = 500;

export interface ConsoleCursor {
  /** The palette the console wears, the cursor's own colour included. */
  paint(palette: TerminalPalette): void;
  /** Green while on; a cursor that does not blink keeps its colour. */
  offRound(on: boolean): void;
  /** The addon now drawing the cells, whose blinker this clock replaces. */
  drawnBy(webgl: WebglAddon): void;
  dispose(): void;
}

/** The part of the WebGL addon's private blinker used here (`CursorBlinkStateManager`). */
interface Blinker {
  isCursorVisible: boolean;
  /** Stops its own timers, leaving the cursor lit. */
  pause(): void;
}

/** The addon's blinker, made anew at every option change; absent while the cursor is steady. */
function blinkerOf(webgl: WebglAddon | null): Blinker | undefined {
  const inside = webgl as unknown as {
    _renderer?: { _cursorBlinkStateManager?: { value?: Blinker } };
  } | null;
  return inside?._renderer?._cursorBlinkStateManager?.value;
}

export function consoleCursor(term: Terminal, initial: TerminalPalette): ConsoleCursor {
  let palette = initial;
  let green = false;
  let lit = true;
  let webgl: WebglAddon | null = null;

  const show = (): void => {
    // Without the keyboard the cursor is a steady outline.
    if (!document.hasFocus() || document.activeElement !== term.textarea) return;
    const blinker = blinkerOf(webgl);
    if (blinker === undefined) return;
    blinker.pause();
    blinker.isCursorVisible = lit;
    const { baseY, cursorY, viewportY } = term.buffer.active;
    const row = baseY + cursorY - viewportY;
    if (row < term.rows) term.refresh(row, row);
  };
  /** One redraw of the screen, as a printed line costs; the glyphs drawn are kept. */
  const colour = (): void => {
    term.options.theme =
      green && term.options.cursorBlink === true ? { ...palette, cursor: palette.green } : palette;
    show();
  };
  const clock = setInterval(() => {
    lit = !lit;
    show();
  }, HALF_BLINK_MS);

  return {
    paint: (next) => {
      palette = next;
      colour();
    },
    offRound: (on) => {
      if (on === green) return;
      green = on;
      colour();
    },
    drawnBy: (addon) => {
      webgl = addon;
      show();
    },
    dispose: () => clearInterval(clock)
  };
}
