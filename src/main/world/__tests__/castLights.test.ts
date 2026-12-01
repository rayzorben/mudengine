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

const world = (runs: unknown[]): CastLightWorld => ({
  supply: () => readSupply({ sh: [], rt: [], ro: [], runs }),
  item: (id) => ITEMS[id],
  spellById: (id) => (id === 2 ? { name: 'illuminate', short: 'illu', mana: 4 } : null)
});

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
    expect(castLights(world(runs))).toEqual([
      { spell: 'illuminate', short: 'illu', mana: 4, item: 'light ball', reach: 100 }
    ]);
  });

  /* Read from the realm databases, 2026-11-30: stock's illuminate is `giveitem 1085`. */
  it('finds illuminate and its light ball in the shipped stock world, and none in Paradigm', () => {
    const stock = WorldGraph.load(path.resolve('resources/world/majormud.jsonl.gz'));
    expect(castLights(stock)).toEqual([
      { spell: 'illuminate', short: 'illu', mana: 4, item: 'light ball', reach: 100 }
    ]);
    expect(stock.item(1085)).toMatchObject({ name: 'light ball', kind: 'light' });
    // Paradigm's illuminate is night vision and hands nothing over.
    const paradigm = WorldGraph.load(path.resolve('resources/world/paradigm.jsonl.gz'));
    expect(castLights(paradigm)).toEqual([]);
  });
});
