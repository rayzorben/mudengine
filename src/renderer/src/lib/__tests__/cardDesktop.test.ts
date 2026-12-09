import { describe, expect, it } from 'vitest';

import { normalizeLayout } from '../../hooks/useCardLayout';
import { consoleLeast, CONSOLE_FLOOR_ROWS, desktopFrom } from '../cardDesktop';
import { CARDS, type CardId } from '../cards';
import { overlaps, type GridBox } from '../railGrid';
import { CONSOLE_COLUMNS } from '../splitter';

const ALL: CardId[] = CARDS.map((card) => card.id);

/** Every card in exactly one place. */
function placedOnce(layout: ReturnType<typeof normalizeLayout>): void {
  const seen = [
    ...layout.rail,
    ...layout.above,
    ...layout.below,
    ...layout.floats.map((float) => float.id),
    ...layout.away
  ];
  expect([...seen].sort()).toEqual([...ALL].sort());
}

describe("the console's card in each kind of layout", () => {
  it('is put away in the classic layout, whatever a stored layout says', () => {
    const layout = normalizeLayout({ rail: ['console', 'map'], rolled: ['console'] });
    expect(layout.away).toContain('console');
    expect(layout.rail).not.toContain('console');
    expect(layout.rolled).not.toContain('console');
    placedOnce(layout);
  });

  it('stands on the desktop rail when a layout put it away or in a strip', () => {
    for (const partial of [{ away: ['console' as const] }, { above: ['console' as const] }, {}]) {
      const layout = normalizeLayout(partial, 'desktop');
      expect(layout.rail).toContain('console');
      expect(layout.away).not.toContain('console');
      expect(layout.above).not.toContain('console');
      placedOnce(layout);
    }
  });

  it('may float on the desktop, but never in a window of its own', () => {
    const float = {
      id: 'console' as const,
      x: 0.1,
      y: 0.1,
      w: 0.5,
      h: 0.6,
      solidity: 1,
      outside: { x: 0, y: 0, w: 800, h: 600 }
    };
    const layout = normalizeLayout({ floats: [float] }, 'desktop');
    expect(layout.floats.find((f) => f.id === 'console')?.outside).toBeUndefined();
  });
});

describe("the console's floor", () => {
  // 100 columns and 40 rows of a 9 by 16 cell, with 24px across and 40px down of chrome.
  const measure = {
    cell: { w: 9, h: 16 },
    box: { w: 100 * 9 + 24, h: 40 * 16 + 40 },
    cols: 100,
    rows: 40,
    panes: { across: 1, down: 1 },
    grid: { cell: 16, gap: 4 }
  };

  it('holds 80 columns and 25 rows with the chrome the card has now', () => {
    const least = consoleLeast(measure);
    expect(least.w * 16 - 4).toBeGreaterThanOrEqual(CONSOLE_COLUMNS * 9 + 24);
    expect(least.h * 16 - 4).toBeGreaterThanOrEqual(CONSOLE_FLOOR_ROWS * 16 + 40);
    // And not a cell more than it needs.
    expect((least.w - 1) * 16 - 4).toBeLessThan(CONSOLE_COLUMNS * 9 + 24);
  });

  it('is bigger than the box when the terminal is short of columns', () => {
    const short = consoleLeast({ ...measure, box: { w: 75 * 9 + 24, h: 600 }, cols: 75 });
    expect(short.w * 16 - 4).toBeGreaterThanOrEqual(CONSOLE_COLUMNS * 9 + 24);
  });

  it('holds the floor in each pane when the console is split', () => {
    const split = consoleLeast({
      ...measure,
      box: { w: 2 * 100 * 9 + 24, h: 680 },
      panes: { across: 2, down: 1 }
    });
    expect(split.w * 16 - 4).toBeGreaterThanOrEqual(2 * CONSOLE_COLUMNS * 9 + 24);
  });
});

describe('the first desktop, made from the classic rail', () => {
  const classic = normalizeLayout({
    rail: ['map', 'vitals', 'combat'],
    spots: { map: { x: 0, y: 0 }, vitals: { x: 29, y: 0 }, combat: { x: 29, y: 14 } },
    sizes: { map: { w: 29, h: 27 }, vitals: { w: 20, h: 14 }, combat: { w: 20, h: 13 } },
    columns: 49
  });
  const start = { columns: 150, console: { w: 50, h: 40 }, railSide: 'right' as const };

  it('stands the console where its track was, at the size it was drawn', () => {
    const desk = normalizeLayout(desktopFrom(classic, start), 'desktop');
    expect(desk.spots.console).toEqual({ x: 0, y: 0 });
    expect(desk.sizes.console).toEqual({ w: 50, h: 40 });
    expect(desk.columns).toBe(150);
  });

  it('stands every rail card beside it, none over another or over the console', () => {
    const desk = desktopFrom(classic, start);
    const boxes: GridBox[] = desk.rail.map((id) => ({ ...desk.spots[id]!, ...desk.sizes[id]! }));
    expect(boxes.every((a, i) => boxes.every((b, j) => i === j || !overlaps(a, b)))).toBe(true);
    for (const id of ['map', 'vitals', 'combat'] as const) {
      expect(desk.spots[id]!.x).toBeGreaterThanOrEqual(50);
      expect(desk.spots[id]!.x + desk.sizes[id]!.w).toBeLessThanOrEqual(150);
    }
  });

  it('stands the console on the right when the rail was on the left', () => {
    const desk = desktopFrom(classic, { ...start, railSide: 'left' });
    expect(desk.spots.console).toEqual({ x: 100, y: 0 });
    expect(desk.spots.map!.x).toBe(0);
  });

  it('leaves the classic layout as it was', () => {
    const before = JSON.stringify(classic);
    desktopFrom(classic, start);
    expect(JSON.stringify(classic)).toBe(before);
  });
});
