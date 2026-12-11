import { describe, expect, it } from 'vitest';

import {
  castable,
  castAsCarried,
  chooseCast,
  handsOver,
  knownCastLights,
  spellLightOf,
  spellVision,
  type CastLight
} from '../castLight';
import type { ActiveBuff, KnownSpell } from '../character';

const cast = (spell: string, item: string, reach: number): CastLight => ({
  kind: 'item',
  spell,
  short: spell.slice(0, 4),
  mana: 4,
  item,
  reach
});
const BALL = cast('illuminate', 'light ball', 100);
const SUN = cast('sunburst', 'sun orb', 250);
/** Spell 26 in stock MajorMUD and Paradigm: `RoomIllu` 175 on its caster. */
const STARLIGHT: CastLight = {
  kind: 'self',
  spell: 'starlight',
  short: 'star',
  mana: 4,
  reach: 175
};
const known = (name: string, over: Partial<KnownSpell> = {}): KnownSpell => ({
  name,
  short: null,
  level: null,
  cost: null,
  ...over
});
const up = (spell: string, over: Partial<ActiveBuff> = {}): ActiveBuff => ({
  spell,
  by: null,
  appliedAt: 0,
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

  /* Paradigm's spell 5820 is a second starlight, cast `strl`, that lights nothing. */
  it('leaves out a spell of a shared name unless the spellbook lists it under the light’s casting word', () => {
    const shared: CastLight = { ...STARLIGHT, sharesName: true };
    expect(knownCastLights([known('starlight', { short: 'strl' })], [shared])).toEqual([]);
    // A row with no word could be either spell.
    expect(knownCastLights([known('starlight')], [shared])).toEqual([]);
    // Positive controls: the light's own word in any case, and a name the realm does not share.
    expect(knownCastLights([known('starlight', { short: 'STAR' })], [shared])).toHaveLength(1);
    expect(knownCastLights([known('starlight', { short: 'strl' })], [STARLIGHT])).toHaveLength(1);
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

  it('weighs a spell that lights its caster by what it adds', () => {
    // −325 wants 175 to be described; −326 is past it.
    expect(chooseCast(-325, 0, [STARLIGHT])).toBe(STARLIGHT);
    expect(chooseCast(-326, 0, [STARLIGHT])).toBeNull();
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

  it('names a spell that lights its caster by the spell', () => {
    expect(castAsCarried(STARLIGHT)).toMatchObject({ name: 'starlight', reach: 175 });
  });
});

describe('a spell that lights its caster', () => {
  it('hands nothing over', () => {
    expect(handsOver(STARLIGHT)).toBe(false);
    expect(handsOver(BALL)).toBe(true);
  });

  it('adds its light to sight while it is up, and is not castable then', () => {
    expect(spellVision([STARLIGHT, BALL], [])).toBe(0);
    expect(castable([STARLIGHT, BALL], [])).toEqual([STARLIGHT, BALL]);
    const buffs = [up('Starlight')];
    expect(spellVision([STARLIGHT, BALL], buffs)).toBe(175);
    expect(castable([STARLIGHT, BALL], buffs)).toEqual([BALL]);
  });

  it('is not up as one of the spells another buff’s sentence could mean, and may still be cast', () => {
    const maybe = [up('faerie fire', { candidates: ['starlight'] })];
    expect(spellVision([STARLIGHT], maybe)).toBe(0);
    expect(castable([STARLIGHT], maybe)).toEqual([STARLIGHT]);
  });

  it('is never up for a spell that hands over an item', () => {
    expect(spellVision([BALL], [up('illuminate')])).toBe(0);
    expect(castable([BALL], [up('illuminate')])).toEqual([BALL]);
  });
});

/* The rows are the shipped worlds', read 2026-12-10. */
describe('spellLightOf', () => {
  const row = { duration: 80, targets: 1, power: [175, 175] as [number, number] };

  it('reads starlight’s room light off its power', () => {
    expect(
      spellLightOf({
        ...row,
        abilities: [
          [14, 0],
          [115, 2092]
        ]
      })
    ).toBe(175);
  });

  it('reads a stated column over the power, and the lower end of a rolled one', () => {
    expect(spellLightOf({ ...row, abilities: [[13, 60]] })).toBe(60);
    expect(spellLightOf({ ...row, power: [95, 120], abilities: [[13, 0]] })).toBe(95);
  });

  it('is 0 for a spell that does anything else: cross of vengeance takes 15 from stealth', () => {
    const cross: Array<[number, number]> = [
      [14, 200],
      [22, 5],
      [27, -15]
    ];
    expect(spellLightOf({ duration: 600, targets: 1, abilities: cross })).toBe(0);
  });

  it('is 0 for one that does not last, is cast on anyone but its caster, or darkens', () => {
    expect(spellLightOf({ ...row, duration: undefined, abilities: [[14, 0]] })).toBe(0);
    expect(spellLightOf({ ...row, targets: 8, abilities: [[14, 0]] })).toBe(0);
    // Paradigm's illuminate: cast on anyone, and no sentences on record for it.
    expect(spellLightOf({ ...row, targets: 2, abilities: [[13, 0]] })).toBe(0);
    expect(spellLightOf({ ...row, targets: undefined, abilities: [[14, 0]] })).toBe(0);
    expect(spellLightOf({ ...row, power: [-999, -999], abilities: [[13, 0]] })).toBe(0);
  });
});
