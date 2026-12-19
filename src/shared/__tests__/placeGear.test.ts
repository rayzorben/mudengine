import { describe, expect, it } from 'vitest';

import { DEFAULT_GEAR_WEIGHTS, type GearWeighing } from '../gearWeighing';
import {
  exposureAt,
  negatingChoice,
  placeChoice,
  savedBy,
  sourcesResisted,
  type PlaceItem,
  type PlaceMonster
} from '../placeGear';
import type { WorldSpell } from '../world';

const RESIST_FIRE = 5;
const RESIST_COLD = 3;
const ARMOUR_CLASS = 2;
const MAX_MANA = 69;
const HP_REGEN = 123;

const spell = (id: number, element: WorldSpell['element'], power: [number, number]): WorldSpell =>
  ({ id, name: `spell ${id}`, element, power, abilities: [[1, 0]] }) as WorldSpell;
const SPELLS = new Map<number, WorldSpell>([
  [1, spell(1, 'fire', [10, 30])],
  [2, spell(2, 'cold', [6, 6])],
  [3, { ...spell(3, 'fire', [50, 50]), abilities: [[18, 10]] }]
]);
const byId = (id: number): WorldSpell | null => SPELLS.get(id) ?? null;

const CASTER: GearWeighing = { weights: DEFAULT_GEAR_WEIGHTS, casts: true, sneaks: false };

const item = (name: string, over: Partial<PlaceItem>): PlaceItem => ({
  name,
  slot: 'torso',
  equipped: false,
  abilities: [],
  armour: { ac: 20, dr: 0 },
  negates: [],
  ...over
});

const blow = { kind: 'melee' as const, chance: 1, energy: 500, min: 1, max: 2, accuracy: 10 };
/** Two swings a round, each landing a 6-point cold spell: 12 cold a round. */
const frostling: PlaceMonster = {
  name: 'frostling',
  profiles: [{ attacks: [{ ...blow, onHit: 2 }], casts: [] }]
};

describe('what a place deals by element', () => {
  it('adds the room spell per round and the worst row of each monster in the room', () => {
    const caster: PlaceMonster = {
      name: 'ice witch',
      profiles: [
        {
          attacks: [{ kind: 'spell', chance: 0.5, spell: 2, castChance: 1, level: 0, energy: 500 }],
          casts: []
        },
        { attacks: [], casts: [{ spell: 2, chance: 1, level: 0 }] }
      ]
    };
    const out = exposureAt(byId(1), [caster], byId);
    expect(out.hits.fire).toBeCloseTo((20 * 5) / 6);
    // 1,000 energy over 0.5 × 500 a swing is four swings, each casting half the time.
    expect(out.hits.cold).toBeCloseTo(12);
    expect(out.from.fire).toEqual([{ kind: 'room', spell: 'spell 1' }]);
    expect(out.from.cold).toEqual([{ kind: 'mob', name: 'ice witch' }]);
  });

  it('counts a hit spell on every blow, the unsafe case, once for each monster standing there', () => {
    expect(exposureAt(null, [frostling], byId).hits.cold).toBeCloseTo(12);
    expect(exposureAt(null, [frostling, frostling], byId).hits.cold).toBeCloseTo(24);
  });

  // The test above is the positive control: the same monster in the room deals cold.
  it('counts nothing for an empty room, whatever its lair could spawn', () => {
    expect(exposureAt(null, [], byId)).toEqual({ hits: {}, from: {}, roomSpell: null });
  });

  it('counts nothing for a spell that does no damage', () => {
    expect(exposureAt(byId(3), [], byId).hits).toEqual({});
  });

  it('names who deals the elements the chosen items resist, each once', () => {
    const place = exposureAt(byId(1), [frostling, frostling], byId);
    expect(sourcesResisted(place, [{ abilities: [[RESIST_COLD, 10]] }])).toEqual([
      { kind: 'mob', name: 'frostling' }
    ]);
    expect(sourcesResisted(place, [{ abilities: [[RESIST_FIRE, 10]] }])).toEqual([
      { kind: 'room', spell: 'spell 1' }
    ]);
  });
});

describe('which carried armour answers it', () => {
  const flame = item('skirts of flame', { abilities: [[RESIST_FIRE, 25]] });

  it('takes the resisting item over the worn one when it saves enough', () => {
    const items = [item('leather tunic', { equipped: true }), flame];
    const choice = placeChoice({ fire: 20 }, items, 2, CASTER);
    expect([...choice.wear]).toEqual([['torso', 'skirts of flame']]);
    expect(choice.refused).toEqual([]);
    expect(savedBy(flame, { fire: 20, cold: 10 })).toBe(5);
  });

  // The realm leaves `abilities` off an item that has none (`Catalogue`): that is a fact, not an unknown.
  it('replaces a worn item that states no abilities', () => {
    const items = [item('leather tunic', { equipped: true, abilities: undefined }), flame];
    expect([...placeChoice({ fire: 20 }, items, 2, CASTER).wear]).toEqual([
      ['torso', 'skirts of flame']
    ]);
  });

  it('keeps on armour the swap would give up, and says what it would give up', () => {
    const plate = item('plate', { equipped: true, armour: { ac: 40, dr: 0 } });
    const choice = placeChoice({ fire: 20 }, [plate, flame], 2, CASTER);
    expect(choice.wear.size).toBe(0);
    expect(choice.refused).toEqual([
      { item: flame, worn: 'plate', lost: [{ ability: ARMOUR_CLASS, by: -20 }] }
    ]);
  });

  it('leaves a slot alone, unsaid, where the worn item states no armour row', () => {
    const unknown = item('plate', { equipped: true, armour: null });
    expect(placeChoice({ fire: 20 }, [unknown, flame], 2, CASTER)).toEqual({
      wear: new Map(),
      refused: []
    });
  });

  /*
   * Rayzor, a priest, 2026-12-09: the sapphire emblem's cold 10 went on over
   * the head of Goru-Nezar's MaxMana 50, and his mana bar fell from 316 to 266.
   */
  it('keeps on an item whose abilities the gear weights count', () => {
    const neck = { slot: 'neck', armour: { ac: 0, dr: 0 } };
    const head = item('severed head of Goru-Nezar', {
      ...neck,
      equipped: true,
      abilities: [[MAX_MANA, 50]]
    });
    const emblem = item('sapphire emblem', {
      ...neck,
      abilities: [
        [RESIST_COLD, 10],
        [HP_REGEN, 5]
      ]
    });
    const choice = placeChoice({ cold: 50 }, [head, emblem], 2, CASTER);
    expect(choice.wear.size).toBe(0);
    expect(choice.refused).toEqual([
      {
        item: emblem,
        worn: 'severed head of Goru-Nezar',
        lost: [{ ability: MAX_MANA, by: -50 }]
      }
    ]);
    // A class without magery counts no mana, so the same swap goes.
    const fighter = placeChoice({ cold: 50 }, [head, emblem], 2, { ...CASTER, casts: false });
    expect(fighter.wear.size).toBe(1);
  });

  it('swaps nothing worn while the class is unread, and wears into an empty slot', () => {
    const unread = { ...CASTER, casts: null };
    const choice = placeChoice(
      { fire: 20 },
      [item('leather tunic', { equipped: true }), flame],
      2,
      unread
    );
    expect(choice.wear.size).toBe(0);
    expect(choice.refused).toEqual([{ item: flame, worn: 'leather tunic', lost: null }]);
    expect(placeChoice({ fire: 20 }, [flame], 2, unread).wear.size).toBe(1);
  });

  it('ignores a resistance to an element the place does not deal', () => {
    const items = [item('fur cloak', { abilities: [[RESIST_COLD, 25]] })];
    expect(placeChoice({ fire: 20 }, items, 2, CASTER).wear.size).toBe(0);
    expect(placeChoice({ cold: 20 }, items, 2, CASTER).wear.size).toBe(1);
  });
});

/* Soul, 2026-12-18: swamp poison (485) is poison, which no resistance touches; swamp boots negate it. */
describe('the room spell a carried item negates', () => {
  const poison = { id: 485, name: 'swamp poison' };
  const boots = item('swamp boots', { slot: 'feet', armour: { ac: 10, dr: 1 }, negates: [485] });
  const starsteel = item('starsteel boots', {
    slot: 'feet',
    equipped: true,
    armour: { ac: 40, dr: 3 }
  });

  it('is read off a room spell that hurts, and not off one that helps', () => {
    const swamp = { ...spell(485, 'poison', [2, 20]), name: 'swamp poison' };
    expect(exposureAt(swamp, [], byId).roomSpell).toEqual(poison);
    expect(exposureAt(SPELLS.get(3)!, [], byId).roomSpell).toBeNull();
    expect(exposureAt(null, [], byId).roomSpell).toBeNull();
  });

  it('puts the negating item on over a better one, and nothing where one is worn already', () => {
    expect([...negatingChoice(poison, [starsteel, boots])]).toEqual([['feet', 'swamp boots']]);
    expect([...negatingChoice(poison, [{ ...boots, equipped: true }])]).toEqual([]);
    expect([...negatingChoice(null, [starsteel, boots])]).toEqual([]);
    expect([...negatingChoice(poison, [starsteel])]).toEqual([]);
  });
});
