import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type CarriedItem, type CharacterState } from '../character';
import { BOUGHT_ROW, normalizeSell } from '../packConfig';
import { sellPicks, sellRowFor, withSold } from '../sellList';

const carried = (name: string, equipped = false): CarriedItem =>
  ({ name, source: 'inventory', slot: null, equipped, charges: null }) as unknown as CarriedItem;

const holding = (items: CarriedItem[]): CharacterState => ({
  ...EMPTY_CHARACTER,
  inventory: { ...EMPTY_CHARACTER.inventory, items }
});

describe('the auto-sell list', () => {
  it('reads a bare name as keeping none, bounds the count and drops a nameless row', () => {
    expect(
      normalizeSell({
        items: ['torch', { name: ' rusty sword ', keep: 2 }, { keep: 3 }, { name: 'x', keep: -4 }]
      })
    ).toEqual({
      items: [
        { name: 'torch', keep: 0 },
        { name: 'rusty sword', keep: 2 },
        { name: 'x', keep: 0 }
      ]
    });
    expect(normalizeSell(undefined)).toEqual({ items: [] });
  });

  it('finds the row by the server rule for a typed name', () => {
    const list = [{ name: 'rusty', keep: 1 }];
    expect(sellRowFor(list, 'rusty sword')).toEqual({ name: 'rusty', keep: 1 });
    expect(sellRowFor(list, 'torch')).toBeNull();
  });

  it('sets the kept count on the row that names it, adds one, and takes every match off', () => {
    const list = [{ name: 'torch', keep: 0 }];
    expect(withSold(list, 'torch', 2)).toEqual([{ name: 'torch', keep: 2 }]);
    expect(withSold(list, 'rusty sword', 0)).toEqual([...list, { name: 'rusty sword', keep: 0 }]);
    expect(withSold([...list, { name: 'Torch', keep: 1 }], 'torch', null)).toEqual([]);
  });

  it('picks the unworn copies over each row’s kept count, per carried name', () => {
    const state = holding([
      carried('torch'),
      carried('torch'),
      carried('torch'),
      carried('rusty sword', true),
      carried('rusty sword'),
      carried('ancient amulet')
    ]);
    const picks = sellPicks(
      state,
      [
        { name: 'torch', keep: 1 },
        { name: 'rusty sword', keep: 0 }
      ],
      []
    );
    expect(picks.map((pick) => [pick.item.name, pick.count])).toEqual([
      ['torch', 2],
      ['rusty sword', 1]
    ]);
    expect(sellPicks(state, [{ name: 'torch', keep: 3 }], [])).toEqual([]);
  });

  it('keeps at least the maximum a supplies row names', () => {
    const state = holding([carried('torch'), carried('torch'), carried('torch')]);
    const torches = { ...BOUGHT_ROW, name: 'torch', min: 1, max: 2, shop: '', at: null };
    const picks = sellPicks(state, [{ name: 'torch', keep: 0 }], [torches]);
    expect(picks.map((pick) => pick.count)).toEqual([1]);
  });
});
