/**
 * Each status line's time at the console's right edge (todos 25, 27), hung
 * off `STAMP_OSC` (`@shared/stamps`): main writes it where a status line row
 * gets its time. A later stamp on the row replaces it; a clear (text over the
 * erased prompt row) takes it off, and text reaching the time hides it.
 * Nothing is registered while the times are off (a marker costs xterm a
 * listener per trimmed line), and a row is drawn only while it shows
 * (`consoleShown`). `mudengine-session` › `parts/terminal.md`.
 */
import type { IDecoration, IMarker, Terminal } from '@xterm/xterm';

import { STAMP_OSC, stampAt } from '@shared/stamps';
import { clockOf } from '@shared/values';
import { shownRows } from './consoleShown';

/** Cells the time takes, `HH:MM:SS`, and the blank one kept on each side of it. */
const STAMP_CELLS = 8;
const STAMP_GAP = 1;

export interface ConsoleStamps {
  /** Draw the times of what is parsed from now on, or let go of every one drawn. */
  show(on: boolean): void;
}

export function drawStamps(term: Terminal): ConsoleStamps {
  let shown = false;
  let last: IMarker | null = null;
  const rows = new Set<IMarker>();
  const showing = shownRows(term);

  const timeOn = (marker: IMarker, at: number): IDecoration | null => {
    const time = term.registerDecoration({ marker, anchor: 'right', width: STAMP_CELLS });
    time?.onRender((element) => {
      element.classList.add('terminal-stamp');
      element.textContent = clockOf(at);
      const text = term.buffer.active.getLine(marker.line)?.translateToString(true) ?? '';
      element.toggleAttribute('data-covered', text.length > term.cols - STAMP_CELLS - STAMP_GAP);
    });
    return time ?? null;
  };

  term.parser.registerOscHandler(STAMP_OSC, (payload) => {
    const stamp = stampAt(payload);
    // A time with the times off says nothing to draw, and moves nothing.
    if (stamp === null || (stamp !== 'clear' && !shown)) return true;
    const buffer = term.buffer.active;
    const line = buffer.baseY + buffer.cursorY;
    // A later stamp on the row replaces what it said; a clear takes it off.
    if (last !== null && !last.isDisposed && last.line === line) last.dispose();
    if (stamp === 'clear') return true;
    const marker = term.registerMarker(0);
    const { at } = stamp;
    showing.add(marker, () => {
      const time = timeOn(marker, at);
      return time === null ? [] : [time];
    });
    rows.add(marker);
    last = marker;
    marker.onDispose(() => {
      rows.delete(marker);
      if (last === marker) last = null;
    });
    return true;
  });

  return {
    show(on) {
      shown = on;
      if (on) return;
      for (const marker of [...rows]) marker.dispose();
    }
  };
}
