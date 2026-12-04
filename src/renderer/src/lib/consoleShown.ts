/**
 * Decorations for the rows a console is showing, and none for the rest. xterm
 * keeps an element for every decoration it has drawn until the line leaves
 * the scrollback, and on each frame visits every one and calls its `onRender`:
 * a tab on the hosted client held 4,900 of them after 25 minutes and gained
 * 200 a minute, each a gear or a glyph that had scrolled off (2026-12-03). A
 * row here is drawn when it comes within a screen of the viewport and let go
 * when it leaves, so a console holds three screens of them at most.
 * `mudengine-ui` › `parts/console.md`, *A row off the screen has no decoration*.
 */
import type { IDecoration, IMarker, Terminal } from '@xterm/xterm';

export interface ShownRow {
  /** What the row draws changed: what it had is let go, and it is drawn again while it shows. */
  redraw(): void;
}

export interface ShownRows {
  /** `draw` hangs the row's decorations off `marker`, each time the row comes into view. */
  add(marker: IMarker, draw: () => IDecoration[]): ShownRow;
}

interface Entry {
  marker: IMarker;
  draw: () => IDecoration[];
  /** Null while the row is out of view. */
  drawn: IDecoration[] | null;
}

export function shownRows(term: Terminal): ShownRows {
  const entries = new Set<Entry>();

  const letGo = (entry: Entry): void => {
    for (const decoration of entry.drawn ?? []) decoration.dispose();
    entry.drawn = null;
  };

  /** A screen either side of the viewport, so a scroll finds its rows already drawn. */
  const settle = (entry: Entry, top: number, end: number): void => {
    const line = entry.marker.line;
    if (line >= top && line < end) entry.drawn ??= entry.draw();
    else if (entry.drawn !== null) letGo(entry);
  };

  const view = (): [number, number] => {
    const top = term.buffer.active.viewportY - term.rows;
    return [top, top + 3 * term.rows];
  };

  const settleAll = (): void => {
    const [top, end] = view();
    for (const entry of entries) settle(entry, top, end);
  };
  // Parsed text moves the rows whether or not a frame is drawn (a console not
  // shown); a scroll by hand says nothing but the frame it draws.
  term.onWriteParsed(settleAll);
  term.onRender(settleAll);

  return {
    add(marker, draw) {
      const entry: Entry = { marker, draw, drawn: null };
      entries.add(entry);
      // xterm disposes a marker's decorations with it.
      marker.onDispose(() => entries.delete(entry));
      settle(entry, ...view());
      return {
        redraw() {
          letGo(entry);
          if (!marker.isDisposed) settle(entry, ...view());
        }
      };
    }
  };
}
