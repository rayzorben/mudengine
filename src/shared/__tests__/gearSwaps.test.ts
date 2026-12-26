import { describe, expect, it } from 'vitest';

import { asGearSwap, ownSetName, purposeOf, withPiece, type SwapPiece } from '../gearSwaps';
import type { GearSet } from '../gear';

const pieces = (...lines: Array<[item: string, worn: boolean]>): SwapPiece[] =>
  lines.reduce<SwapPiece[]>((so, [item, worn]) => withPiece(so, item, worn), []);

describe("the pieces of another player's gear swap", () => {
  it('pairs what came off with what replaced it, two rings off and then two on included', () => {
    // Zimmer, OCI capture 2026-12-25 19:53:24.
    const read = pieces(
      ['bracers of aggression', false],
      ['bands of invocation', true],
      ['bladeseal', false],
      ['gold jeweled ring', false],
      ['lightstone ring', true],
      ['ruby-eyed skull ring', true]
    );
    expect(read).toEqual([
      { off: 'bracers of aggression', on: 'bands of invocation' },
      { off: 'bladeseal', on: 'lightstone ring' },
      { off: 'gold jeweled ring', on: 'ruby-eyed skull ring' }
    ]);
  });

  it('leaves a side empty where only one was printed', () => {
    expect(pieces(['torch', true])).toEqual([{ off: null, on: 'torch' }]);
    expect(pieces(['torch', false])).toEqual([{ off: 'torch', on: null }]);
  });
});

describe("the player's own name for a set", () => {
  const set = (name: string, when: GearSet['when'], ...wear: string[]): GearSet => ({
    name,
    when,
    mob: '',
    wear
  });
  // Cretin's sets as his profile held them on 2026-12-26, the default shortened.
  const SETS = [
    set('Hit Point Regen', 'resting-hp', 'trollskin belt', 'sparkling pendant'),
    set(
      'Default (Combat)',
      'default',
      'crimson earrings',
      'Crest of Arlysia',
      'sash of the arch-mage',
      'silversilk gloves'
    ),
    set('Resting for Mana', 'resting-mana', 'diamond earrings', 'rainbow stone', 'silver gloves')
  ];

  it('names a set by its pieces, and the default set by its own', () => {
    expect(ownSetName(SETS, ['diamond earrings', 'rainbow stone'])).toBe('Resting for Mana');
    expect(ownSetName(SETS, ['Crest of Arlysia', 'crimson earrings'])).toBe('Default (Combat)');
  });

  it('names the set a change went to where pieces of the default went back on with it', () => {
    const worn = ['crimson earrings', 'sparkling pendant', 'silversilk gloves', 'trollskin belt'];
    expect(ownSetName(SETS, worn)).toBe('Hit Point Regen');
  });

  it('names none for a piece in no set, for two sets at once, or for nothing put on', () => {
    expect(ownSetName(SETS, ['diamond earrings', 'phoenix feather'])).toBeNull();
    expect(ownSetName(SETS, ['diamond earrings', 'trollskin belt'])).toBeNull();
    expect(ownSetName(SETS, [])).toBeNull();
    expect(ownSetName([], ['diamond earrings'])).toBeNull();
  });
});

describe('what a set is worn for', () => {
  it('is settled by enough sightings that agree', () => {
    expect(purposeOf({ resting: 2, fighting: 0 }, 3, 0.8)).toBeNull();
    expect(purposeOf({ resting: 3, fighting: 0 }, 3, 0.8)).toBe('resting');
    expect(purposeOf({ resting: 1, fighting: 4 }, 3, 0.8)).toBe('fighting');
    expect(purposeOf({ resting: 2, fighting: 3 }, 3, 0.8)).toBeNull();
    expect(purposeOf(undefined, 3, 0.8)).toBeNull();
  });
});

describe('a swap read back from a record', () => {
  it('is kept whole, and refused where any part is not one', () => {
    const swap = {
      player: 'Zooper',
      set: { kind: 'purpose', purpose: 'resting' },
      pieces: [{ off: 'reading glasses', on: null }]
    };
    expect(asGearSwap(swap)).toEqual(swap);
    expect(asGearSwap({ ...swap, set: null })).toEqual({ ...swap, set: null });
    expect(asGearSwap({ ...swap, set: { kind: 'purpose', purpose: 'dancing' } })).toBeNull();
    expect(asGearSwap({ ...swap, pieces: [{ off: 3, on: null }] })).toBeNull();
    expect(asGearSwap({ ...swap, player: undefined })).toBeNull();
  });
});
