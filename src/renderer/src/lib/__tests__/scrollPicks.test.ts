import { describe, expect, it } from 'vitest';

import type { ScrollOffer } from '@shared/learning';
import { cashStand, checkedOffers, scrollCost, scrollTripPicks } from '../scrollPicks';

const offer = (item: number, charged: number | null): ScrollOffer => ({
  item,
  name: `scroll ${item}`,
  spell: `spell ${item}`,
  short: null,
  level: 1,
  mana: 2,
  verdict: 'learns',
  shop: 'Magic Shop',
  room: '1/10',
  place: 'Magic Shop',
  moves: 4,
  charged
});

describe("the Spells face's picks", () => {
  it('starts a scroll the server may refuse unchecked, and a click turns either over', () => {
    const maybe = { ...offer(4, 50), verdict: 'unknown' as const };
    expect(checkedOffers([offer(1, 100), maybe], new Set()).map((each) => each.item)).toEqual([1]);
    expect(checkedOffers([offer(1, 100), maybe], new Set([1, 4])).map((each) => each.item)).toEqual(
      [4]
    );
  });

  it('buys everything but what was unchecked, and counts the unpriced apart', () => {
    const checked = checkedOffers([offer(1, 100), offer(2, 300), offer(3, null)], new Set([2]));
    expect(checked.map((each) => each.item)).toEqual([1, 3]);
    expect(scrollCost(checked)).toEqual({ count: 2, copper: 100, unpriced: 1 });
    expect(scrollTripPicks(checked)).toEqual([
      { item: 1, name: 'scroll 1', replaces: null },
      { item: 3, name: 'scroll 3', replaces: null }
    ]);
  });

  it('says whether the purse, the bank or neither pays', () => {
    expect(cashStand(500, 200, 1000)).toEqual({ stand: 'bank', draw: 300, short: 0 });
    expect(cashStand(500, 200, 100)).toEqual({ stand: 'short', draw: 100, short: 200 });
  });

  it('never says short, or draws from a bank, on a figure not read', () => {
    expect(cashStand(500, null, null)).toEqual({ stand: 'unread', draw: 0, short: 0 });
    // The trip walks to no bank for an unread purse, so the face promises none.
    expect(cashStand(500, null, 600)).toEqual({ stand: 'unread', draw: 0, short: 0 });
    // A purse short of the cost with no bank on record is not known to be short.
    expect(cashStand(500, 200, null)).toEqual({ stand: 'unread', draw: 0, short: 0 });
    expect(cashStand(100, 200, null)).toEqual({ stand: 'purse', draw: 0, short: 0 });
  });
});
