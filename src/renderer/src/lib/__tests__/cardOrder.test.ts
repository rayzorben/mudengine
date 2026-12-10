import { describe, expect, it } from 'vitest';

import { byCardLabel, cardLabel, CARDS, type CardId } from '../cards';

describe('the put-away list', () => {
  it('lists cards by label, whatever order they were put away in', () => {
    const away: CardId[] = ['self', 'notifications', 'map', 'inventory', 'gang'];
    const labels = byCardLabel(away).map(cardLabel);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    expect(byCardLabel(away)).toHaveLength(away.length);
  });

  it('leaves the list it was given as it was', () => {
    const away: CardId[] = CARDS.map((card) => card.id).reverse();
    const before = [...away];
    byCardLabel(away);
    expect(away).toEqual(before);
  });
});
