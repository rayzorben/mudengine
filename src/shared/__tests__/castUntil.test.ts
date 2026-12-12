import { describe, expect, it } from 'vitest';

import { normalizeBlessings } from '../blessings';
import {
  asCastUntil,
  mostRolled,
  readsAbility,
  reachOf,
  rollRange,
  rollsOf,
  spellEffectSum
} from '../castUntil';
import type { WorldSpell } from '../world';

/** Paradigm's `mana flux` row (`resources/world/paradigm.jsonl.gz`, format 92). */
const flux: WorldSpell = {
  id: 406,
  name: 'mana flux',
  short: 'flux',
  level: 16,
  mana: 20,
  duration: 70,
  abilities: [
    [145, 0],
    [120, 1111],
    [115, 1112],
    [122, 748]
  ],
  power: [-115, 140],
  cap: 75,
  minGrowth: [1, 1],
  maxGrowth: [2, 3]
};

describe('what a spell rolls', () => {
  it('is the abilities its row states at 0, with the scaling and the cost', () => {
    expect(rollsOf(flux)).toEqual({
      abilities: [145],
      scaling: { power: [-115, 140], cap: 75, minGrowth: [1, 1], maxGrowth: [2, 3] },
      mana: 20
    });
  });

  it('is nothing for a spell of one fixed figure', () => {
    // `form of the crane`: a power of 150 both ends and no growth.
    expect(
      rollsOf({ id: 838, name: 'form of the crane', abilities: [[148, 0]], power: [150, 150] })
    ).toBeUndefined();
    expect(rollsOf({ id: 1, name: 'bless', abilities: [[22, 5]], power: [1, 9] })).toBeUndefined();
  });

  it('ranges with the level, as far as the cap', () => {
    // Cretin at level 26 rolled 71 (OCI, 2026-12-12 03:22:31).
    expect(rollRange(rollsOf(flux)!.scaling, 26)).toEqual([-89, 179]);
    expect(rollRange(rollsOf(flux)!.scaling, 75)).toEqual(rollRange(rollsOf(flux)!.scaling, 90));
  });

  it('gives the share of casts that reach a figure', () => {
    expect(reachOf([3, 6], 6)).toBe(0.25);
    expect(reachOf([3, 6], 3)).toBe(1);
    expect(reachOf([3, 6], 7)).toBe(0);
    expect(reachOf([-89, 179], 100)).toBeCloseTo(80 / 269);
  });

  it('knows the most a row can ask of its spell, and nothing where it cannot tell', () => {
    expect(mostRolled(flux, 145, 26)).toBe(179);
    expect(mostRolled(flux, 145, null)).toBeNull();
    expect(mostRolled(flux, 2, 26)).toBeNull();
    // A figure the row states is the most there is, at any level.
    expect(mostRolled(flux, 120, null)).toBe(1111);
    expect(mostRolled(null, 145, 26)).toBeNull();
  });
});

describe('the row as a file states it', () => {
  it('reads an ability and a figure, which may be negative', () => {
    expect(asCastUntil({ ability: 145, atLeast: 100 })).toEqual({ ability: 145, atLeast: 100 });
    expect(asCastUntil({ ability: '145', atLeast: -5 })).toEqual({ ability: 145, atLeast: -5 });
  });

  it('keeps a row with no ability typed yet, which reads nothing', () => {
    expect(asCastUntil({ atLeast: 100 })).toEqual({ ability: 0, atLeast: 100 });
    expect(readsAbility({ ability: 0, atLeast: 100 })).toBe(false);
    expect(asCastUntil('145')).toBeUndefined();
  });

  it('is kept on a self row and dropped from a party row', () => {
    const until = { ability: 145, atLeast: 100 };
    const [self, party] = normalizeBlessings([
      { spell: 'mana flux', target: 'self', until },
      { spell: 'bless', target: 'party', until }
    ]);
    expect(self?.until).toEqual(until);
    expect(party !== undefined && 'until' in party).toBe(false);
  });
});

describe('the Spell effects sum of a listing', () => {
  const listing = { sums: { 145: 161 }, spells: { 145: 71 }, complete: true, at: 1 };

  it('is the section figure, never the sum across sections', () => {
    expect(spellEffectSum(listing, 145)).toBe(71);
  });

  it('is zero for an id a complete listing leaves out of the section', () => {
    expect(spellEffectSum(listing, 2)).toBe(0);
  });

  it('is unknown before a listing, short of its end, or kept without sections', () => {
    expect(spellEffectSum(null, 145)).toBeNull();
    expect(spellEffectSum({ ...listing, complete: false }, 2)).toBeNull();
    expect(spellEffectSum({ sums: { 145: 161 }, complete: true, at: 1 }, 145)).toBeNull();
  });
});
