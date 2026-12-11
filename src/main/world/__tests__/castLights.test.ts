import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { castLights, type CastLightWorld } from '../castLights';
import { readSupply } from '../supply';
import { WorldGraph } from '../WorldGraph';

const ITEMS: Record<number, ReturnType<CastLightWorld['item']>> = {
  1085: { name: 'light ball', kind: 'light', abilities: [[54, 100]] },
  7: { name: 'dull lamp', kind: 'light', abilities: [] },
  9: { name: 'rope' }
};

const world = (
  runs: unknown[],
  spells: ReturnType<CastLightWorld['searchSpells']> = []
): CastLightWorld => ({
  supply: () => readSupply({ sh: [], rt: [], ro: [], runs }),
  item: (id) => ITEMS[id],
  spellById: (id) => (id === 2 ? { name: 'illuminate', short: 'illu', mana: 4 } : null),
  searchSpells: () => spells
});

const ILLUMINATE = {
  kind: 'item',
  spell: 'illuminate',
  short: 'illu',
  mana: 4,
  item: 'light ball',
  reach: 100
};
const STARLIGHT = { kind: 'self', spell: 'starlight', short: 'star', mana: 4, reach: 175 };

describe('castLights', () => {
  it('reads a cast run whose item is a light with a stated reach', () => {
    const runs = [
      {
        k: 'cast',
        sp: 2,
        gi: [
          [1085, 1],
          [7, 1],
          [9, 1]
        ]
      },
      // A used item's spell is not one a player casts, and spell 5 has no row.
      { k: 'use', it: 40, gi: [[1085, 1]] },
      { k: 'cast', sp: 5, gi: [[1085, 1]] }
    ];
    expect(castLights(world(runs))).toEqual([ILLUMINATE]);
  });

  it('reads a spell that is itself a light, where a player pays mana for it', () => {
    const light = { duration: 80, targets: 1, abilities: [[14, 0]] as Array<[number, number]> };
    const spells = [
      {
        ...light,
        name: 'starlight',
        short: 'star',
        mana: 4,
        power: [175, 175] as [number, number]
      },
      // A monster's or an item's row states no mana.
      { ...light, name: 'lady dark death', power: [9999, 9999] as [number, number] }
    ];
    expect(castLights(world([], spells))).toEqual([STARLIGHT]);
  });

  /*
   * Read from the realm databases: stock's illuminate is `giveitem 1085`
   * (2026-11-30), and starlight is spell 26 in both worlds (2026-12-10).
   */
  it('finds illuminate’s light ball and starlight in the shipped stock world', () => {
    const stock = WorldGraph.load(path.resolve('resources/world/majormud.jsonl.gz'));
    expect(castLights(stock)).toEqual([ILLUMINATE, STARLIGHT]);
    expect(stock.item(1085)).toMatchObject({ name: 'light ball', kind: 'light' });
  });

  /*
   * Paradigm's illuminate is night vision cast on anyone and hands nothing
   * over; its second starlight (5820, `strl`) lights nothing.
   */
  it('finds one starlight in Paradigm, marked as sharing its name', () => {
    const paradigm = WorldGraph.load(path.resolve('resources/world/paradigm.jsonl.gz'));
    expect(castLights(paradigm)).toEqual([{ ...STARLIGHT, sharesName: true }]);
  });
});
