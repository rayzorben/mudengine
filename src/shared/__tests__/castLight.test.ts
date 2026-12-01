import { describe, expect, it } from 'vitest';

import { castAsCarried, chooseCast, knownCastLights, type CastLight } from '../castLight';
import type { KnownSpell } from '../character';

const cast = (spell: string, item: string, reach: number): CastLight => ({
  spell,
  short: spell.slice(0, 4),
  mana: 4,
  item,
  reach
});
const BALL = cast('illuminate', 'light ball', 100);
const SUN = cast('sunburst', 'sun orb', 250);
const known = (name: string, over: Partial<KnownSpell> = {}): KnownSpell => ({
  name,
  short: null,
  level: null,
  cost: null,
  ...over
});

describe('knownCastLights', () => {
  it('keeps the spells the spellbook lists, whatever the case, at the spellbook’s word and cost', () => {
    const book = [known('Illuminate', { short: 'lumi', cost: 6 }), known('bless')];
    expect(knownCastLights(book, [BALL, SUN])).toEqual([{ ...BALL, short: 'lumi', mana: 6 }]);
  });

  it('keeps the realm’s word and mana where the spellbook states neither', () => {
    expect(knownCastLights([known('illuminate')], [BALL])).toEqual([BALL]);
  });

  it('is empty for a spellbook not read yet', () => {
    expect(knownCastLights(null, [BALL])).toEqual([]);
  });
});

describe('chooseCast', () => {
  it('takes the least reach that makes the room readable', () => {
    // −175 with no vision wants 25 to be described at all.
    expect(chooseCast(-175, 0, [SUN, BALL])).toBe(BALL);
    expect(chooseCast(-300, 0, [SUN, BALL])).toBe(SUN);
  });

  it('is null where nothing reaches', () => {
    expect(chooseCast(-300, 0, [BALL])).toBeNull();
    expect(chooseCast(-175, 0, [])).toBeNull();
  });

  it('aims past dim under dim, and settles for readable where nothing reaches that far', () => {
    expect(chooseCast(-175, 0, [SUN, BALL], true)).toBe(SUN);
    expect(chooseCast(-175, 0, [BALL], true)).toBe(BALL);
  });

  it('tries the strongest in a dark room the realm records no level for', () => {
    expect(chooseCast(undefined, 0, [BALL, SUN])).toBe(SUN);
  });
});

describe('castAsCarried', () => {
  it('is the unlit light the cast would put in the pack', () => {
    expect(castAsCarried(BALL)).toEqual({
      name: 'light ball',
      reach: 100,
      charges: null,
      lit: false
    });
  });
});
