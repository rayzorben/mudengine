import { describe, expect, it } from 'vitest';

import {
  keepsFixedCards,
  withCellsPerRow,
  withGridSizes,
  withRailColumns
} from '../layoutMigration';
import { onRail, type RailKept } from '../railCards';
import { arrange } from '../railGrid';

/*
 * A rail 900px tall, 16px rows and a 12px gap: a card that took a fifth of
 * it was a 180px box, which is twelve rows with the gap under it.
 */
const rail = () => ({ rail: 900, row: 16, gap: 12 });

describe('a layout stored before the rail was a grid', () => {
  it('turns each dragged height into whole cells and drops the old key', () => {
    const before = {
      rail: ['vitals', 'map'],
      heights: { vitals: 0.2, map: 0.19072284638633671 },
      rolled: []
    };
    expect(withGridSizes(before, rail)).toEqual({
      rail: ['vitals', 'map'],
      sizes: { vitals: { h: 12 }, map: { h: 11 } },
      rolled: []
    });
  });

  it('drops a height that is not a number', () => {
    expect(withGridSizes({ heights: { room: 'tall' } }, rail)).toEqual({ sizes: {} });
  });

  it('keeps the shipped sizes when the rail cannot be measured', () => {
    const unmeasured = () => ({ rail: 0, row: 0, gap: 0 });
    expect(withGridSizes({ heights: { room: 0.5 } }, unmeasured)).toEqual({ sizes: {} });
  });

  it('hands back the same object for a layout already in the new shape', () => {
    const after = { rail: ['room'], sizes: { room: { w: 9, h: 9 } } };
    expect(withGridSizes(after, rail)).toBe(after);
  });
});

describe('a layout stored before it kept the width of its rail', () => {
  /* Festus's rail as it was stored on 2026-10-05: two columns filling 49 cells. */
  const festus = {
    rail: ['vitals', 'map', 'conversation'],
    sizes: {
      vitals: { w: 20, h: 14 },
      map: { w: 29, h: 27 },
      conversation: { w: 49, h: 22 },
      inventory: { w: 20, h: 16 }
    },
    spots: { vitals: { x: 29, y: 0 }, map: { x: 0, y: 0 }, conversation: { x: 0, y: 49 } }
  };

  it('is kept on the rail the arrangement fills, its order the order it is read in', () => {
    expect(withRailColumns(festus)).toEqual({
      ...festus,
      rail: ['map', 'vitals', 'conversation'],
      columns: 49
    });
  });

  /* Main's rail: two cards placed with no size, beside a table that shipped 20 wide. */
  it('gives a placed card with no size the size it was drawn at then', () => {
    const main = {
      spots: { vitals: { x: 0, y: 0 }, room: { x: 17, y: 13 }, self: { x: 34, y: 0 } },
      sizes: { room: { w: 17, h: 12 } }
    };
    expect(withRailColumns(main)).toEqual({
      spots: main.spots,
      sizes: { room: { w: 17, h: 12 }, vitals: { w: 17, h: 13 }, self: { w: 20, h: 21 } },
      columns: 54
    });
  });

  it('hands back the same object for a layout with nothing to add', () => {
    const after = { spots: { room: { x: 0, y: 3 } }, sizes: {}, columns: 40 };
    expect(withRailColumns(after)).toBe(after);
    const fresh = { rail: ['room'] };
    expect(withRailColumns(fresh)).toBe(fresh);
  });
});

describe('a layout stored while a cell was a whole console row', () => {
  const before = {
    rail: ['map', 'vitals'],
    spots: { map: { x: 0, y: 0 }, vitals: { x: 29, y: 3 } },
    sizes: { vitals: { w: 20, h: 14 } },
    columns: 49
  };

  it('stands every card where it was, in half rows, once', () => {
    const after = withCellsPerRow(before);
    expect(after).toEqual({
      rail: ['map', 'vitals'],
      spots: { map: { x: 0, y: 0 }, vitals: { x: 58, y: 6 } },
      sizes: { map: { w: 58, h: 54 }, vitals: { w: 40, h: 28 } },
      columns: 98,
      cellsPerRow: 2
    });
    expect(withCellsPerRow(after)).toBe(after);
  });

  /* At 48 rows' width Map is 28.4 across, kept as 28; in half rows it rounds to 57, over Vitals. */
  it('leaves a card with no size of its own clear of the one beside it, at every width', () => {
    for (let columns = 30; columns <= 90; columns += 1) {
      const across = Math.round((29 * columns) / 49);
      const kept = withCellsPerRow({
        spots: { map: { x: 0, y: 0 }, vitals: { x: across, y: 0 } },
        columns
      });
      const layout = kept as unknown as RailKept;
      const drawn = arrange(onRail(['map', 'vitals'], layout, layout.columns).cards, 2 * columns);
      expect(drawn.get('map')).toEqual({ x: 0, y: 0, w: 2 * across, h: 54 });
      expect(drawn.get('vitals')).toMatchObject({ x: 2 * across, y: 0, h: 28 });
    }
  });
});

/*
 * A layout kept before the toolbar was fixed above the console (user,
 * 2026-11-02) is written back with it there; one that already has it there
 * is read as it is. The first case is the positive control: the check
 * returns true for a layout that already has the toolbar there.
 */
describe('a layout kept before the toolbar was fixed above the console', () => {
  it('is found when the toolbar stands anywhere but open in the strip above', () => {
    expect(keepsFixedCards({ above: ['toolbar'], rail: ['map'] })).toBe(true);
    expect(keepsFixedCards({ above: [], rail: ['toolbar'] })).toBe(false);
    expect(keepsFixedCards({ below: ['toolbar'] })).toBe(false);
    expect(keepsFixedCards({ away: ['toolbar'] })).toBe(false);
    expect(keepsFixedCards({ floats: [{ id: 'toolbar' }] })).toBe(false);
    expect(keepsFixedCards({ above: ['toolbar'], rolled: ['toolbar'] })).toBe(false);
  });
});
