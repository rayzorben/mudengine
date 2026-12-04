import { describe, expect, it } from 'vitest';
import { Terminal, type IDecoration } from '@xterm/xterm';

import { shownRows } from '../consoleShown';

/*
 * A tab on the hosted client held 4,900 decorations after 25 minutes and
 * gained 200 a minute (2026-12-03): xterm keeps one, with its element, until
 * the line leaves the scrollback. A real xterm, headless.
 */
const ROWS = 10;

const parsed = (term: Terminal, bytes = ''): Promise<void> =>
  new Promise((done) => term.write(bytes, done));

function console80() {
  const term = new Terminal({ cols: 80, rows: ROWS, scrollback: 1000, allowProposedApi: true });
  const rows = shownRows(term);
  const live = new Set<IDecoration>();
  let drawn = 0;
  /** A row with one decoration, on the line the cursor is on. */
  const add = () => {
    const marker = term.registerMarker(0);
    return rows.add(marker, () => {
      const decoration = term.registerDecoration({ marker });
      if (!decoration) return [];
      drawn += 1;
      live.add(decoration);
      decoration.onDispose(() => live.delete(decoration));
      return [decoration];
    });
  };
  return { term, add, live, drawn: () => drawn };
}

describe('the rows a console draws decorations on', () => {
  it('draws a row parsed on the screen, and lets it go a screen above the viewport', async () => {
    const { term, add, live } = console80();
    await parsed(term, 'a gear\r\n');
    add();
    expect(live.size).toBe(1);
    // Positive control: still within a screen of the viewport.
    await parsed(term, 'line\r\n'.repeat(ROWS));
    expect(live.size).toBe(1);
    await parsed(term, 'line\r\n'.repeat(2 * ROWS));
    expect(live.size).toBe(0);
  });

  it('holds three screens of rows however many are parsed', async () => {
    const { term, add, live, drawn } = console80();
    for (let line = 0; line < 400; line += 1) {
      await parsed(term, 'a gear\r\n');
      add();
    }
    expect(drawn()).toBe(400);
    expect(live.size).toBeLessThanOrEqual(3 * ROWS);
    expect(live.size).toBeGreaterThan(ROWS);
  });

  it('draws a row again when the reader scrolls back to it', async () => {
    const { term, add, live, drawn } = console80();
    await parsed(term, 'a gear\r\n');
    add();
    await parsed(term, 'line\r\n'.repeat(5 * ROWS));
    expect(live.size).toBe(0);
    term.scrollToTop();
    // Headless draws no frame, so the next parse stands in for it.
    await parsed(term);
    expect(live.size).toBe(1);
    expect(drawn()).toBe(2);
  });

  it('draws a changed row again only while it shows, and nothing once its line is gone', async () => {
    const { term, add, live, drawn } = console80();
    await parsed(term, 'a gear\r\n');
    const row = add();
    row.redraw();
    expect(drawn()).toBe(2);
    expect(live.size).toBe(1);
    await parsed(term, 'line\r\n'.repeat(5 * ROWS));
    row.redraw();
    expect(drawn()).toBe(2);
    // Past the scrollback xterm disposes the marker, and the row with it.
    await parsed(term, 'line\r\n'.repeat(1100));
    term.scrollToTop();
    await parsed(term);
    row.redraw();
    expect(drawn()).toBe(2);
    expect(live.size).toBe(0);
  });
});
