import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, NO_COINS, type CarriedItem, type CharacterState } from '../character';
import { BOUGHT_ROW, normalizeStash, type StashConfig, type SupplyItem } from '../packConfig';
import { stashPlan } from '../stashPlan';

const carried = (name: string, equipped = false): CarriedItem =>
  ({ name, source: 'inventory', slot: null, equipped, charges: null }) as unknown as CarriedItem;

const holding = (
  items: CarriedItem[],
  coins: Partial<CharacterState['inventory']['coins']> = {}
): CharacterState => ({
  ...EMPTY_CHARACTER,
  inventory: { ...EMPTY_CHARACTER.inventory, items, coins: { ...NO_COINS, ...coins } }
});

const shells = (count: number): CarriedItem[] =>
  Array.from({ length: count }, () => carried('giant crab shell'));

const LIST: StashConfig = {
  items: [
    { name: 'giant crab shell', keep: 1, where: 'every' },
    { name: 'red chitin', keep: 0, where: 'named' }
  ],
  coinsUpTo: 'silver'
};

const torches: SupplyItem = {
  ...BOUGHT_ROW,
  name: 'torch',
  min: 2,
  max: 3,
  shop: '',
  at: null,
  stash: true
};

describe('what a stash point hides', () => {
  it('hides every row marked every above what it keeps, and coin up to the chosen coin', () => {
    const state = holding([...shells(4), carried('red chitin')], {
      copper: 40,
      silver: 3,
      gold: 9
    });
    expect(stashPlan(state, true, LIST, [])).toEqual({
      items: [{ name: 'giant crab shell', count: 3 }],
      coins: [
        { coin: 'copper', count: 40 },
        { coin: 'silver', count: 3 }
      ]
    });
  });

  it('hides only what a named stop names, and no coin', () => {
    const state = holding([...shells(4), carried('red chitin'), carried('red chitin')], {
      copper: 40
    });
    expect(stashPlan(state, ['red chitin'], LIST, [])).toEqual({
      items: [{ name: 'red chitin', count: 2 }],
      coins: []
    });
  });

  it("hides a supplies row's extra above its maximum", () => {
    const state = holding(Array.from({ length: 5 }, () => carried('torch')));
    expect(stashPlan(state, true, LIST, [torches]).items).toEqual([{ name: 'torch', count: 2 }]);
  });

  it('never counts a worn copy', () => {
    const state = holding([carried('giant crab shell', true), ...shells(1)]);
    expect(stashPlan(state, true, LIST, []).items).toEqual([]);
  });

  it('reads a list row written as a bare name, and drops a coin it does not know', () => {
    expect(normalizeStash({ items: ['giant crab shell'], coinsUpTo: 'doubloon' })).toEqual({
      items: [{ name: 'giant crab shell', keep: 0, where: 'every' }],
      coinsUpTo: null
    });
  });
});
