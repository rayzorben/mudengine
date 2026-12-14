import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { KeyDoubts } from '../KeyDoubts';

function ring(keys: string[], maybeRows: number[], rows: number[] = []): CharacterState {
  return {
    ...EMPTY_CHARACTER,
    inventory: { ...EMPTY_CHARACTER.inventory, keys, rows, maybeRows, listedAt: 1 }
  };
}

describe('the rows a shared key name was refused as', () => {
  it('rules a refused row out for the keys it was heard against', () => {
    const doubts = new KeyDoubts();
    const iron = ring(['iron key'], [338, 1532, 1945]);
    expect(doubts.open(iron)).toEqual([338, 1532, 1945]);
    expect(doubts.refuse(iron, 338, 'iron key')).toBe(true);
    expect(doubts.open(iron)).toEqual([1532, 1945]);
  });

  it('asks again once the keys change', () => {
    const doubts = new KeyDoubts();
    doubts.refuse(ring(['iron key'], [338, 1532, 1945]), 338, 'iron key');
    const more = ring(['iron key', 'bone key'], [338, 1532, 1945], [177]);
    expect(doubts.open(more)).toEqual([338, 1532, 1945]);
  });

  it('rules nothing out with two keys of the name, or for a row the name settles', () => {
    const doubts = new KeyDoubts();
    const two = ring(['iron key', 'iron key'], [338, 1532, 1945]);
    expect(doubts.refuse(two, 338, 'iron key')).toBe(false);
    expect(doubts.open(two)).toEqual([338, 1532, 1945]);
    expect(doubts.refuse(ring(['bone key'], [], [177]), 177, 'bone key')).toBe(false);
  });
});
