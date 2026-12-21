import { describe, expect, it } from 'vitest';
import { NO_REFERRED_NAMES } from '@shared/abilities';
import type { UiLookup } from '@shared/i18n';
import type { WorldItem } from '@shared/world';
import { effectPairs, itemFaces, waysToGet } from '../itemFaces';
import { itemStrip, type StripNames } from '../itemStrip';

const t: UiLookup = (key, params) =>
  params === undefined ? key : `${key} ${Object.values(params).join(' ')}`;

const names: StripNames = {
  family: 'greatermud',
  classNames: { 3: 'Paladin', 4: 'Cleric', 5: 'Priest', 6: 'Missionary', 1: 'Warrior' },
  raceNames: { 5: 'Elf' },
  referred: NO_REFERRED_NAMES,
  namesShown: 2
};

/** The golden chalice as the realm states it: level 10, an alignment gate, four classes. */
const chalice: WorldItem = {
  id: 499,
  name: 'golden chalice',
  slot: 'Off-Hand',
  encumbrance: 50,
  price: 200,
  uses: -1,
  minLevel: 10,
  classes: [3, 4, 5, 6],
  abilities: [
    [135, 10],
    [34, 2],
    [98, 0]
  ],
  mobs: ['greater hellion']
};

const keys = (item: WorldItem, blocked: Parameters<typeof itemStrip>[1] = null): string[] =>
  itemStrip(item, blocked, names, t).map((fact) => fact.key);

describe("an item's strip of facts", () => {
  it('states the slot, the weight and every gate on who may use it', () => {
    expect(keys(chalice)).toEqual(['slot', 'weight', 'level', 'gate-98', 'classes']);
  });

  it('states how many the realm allows of a limited item, after its level', () => {
    const shield = itemStrip({ ...chalice, limit: 3 }, null, names, t);
    expect(shield.map((fact) => fact.key)).toEqual([
      'slot',
      'weight',
      'level',
      'limit',
      'gate-98',
      'classes'
    ]);
    expect(shield.find((fact) => fact.key === 'limit')?.text).toBe(
      'cards.reference.item.strip.limit 3'
    );
  });

  it('counts a long class list and names a short one', () => {
    const strip = itemStrip(chalice, null, names, t);
    expect(strip.find((fact) => fact.key === 'classes')?.text).toBe(
      'cards.reference.item.strip.classes 4'
    );
    const battleaxe = itemStrip({ ...chalice, classes: [1] }, null, names, t);
    expect(battleaxe.find((fact) => fact.key === 'classes')?.text).toBe('Warrior');
  });

  it('marks only the gate this character fails, with the reason', () => {
    const strip = itemStrip(chalice, { kind: 'class', allowed: [3, 4, 5, 6] }, names, t);
    const failed = strip.filter((fact) => fact.failed !== null);
    expect(failed.map((fact) => fact.key)).toEqual(['classes']);
    expect(failed[0]?.failed).toContain('Paladin, Cleric, Priest, Missionary');
  });

  it('marks nothing for a character nothing known stops', () => {
    expect(itemStrip(chalice, null, names, t).every((fact) => fact.failed === null)).toBe(true);
  });

  it('adds the reason as a fact of its own where no fact above states it', () => {
    const strip = itemStrip(chalice, { kind: 'antiMagic' }, names, t);
    expect(strip.at(-1)).toEqual({
      key: 'blocked',
      text: 'cards.inventory.blocked.byAntiMagic',
      failed: 'cards.inventory.blocked.byAntiMagic'
    });
  });
});

describe("an item's faces", () => {
  const inputs = { seen: [], rarity: null, acquirable: false, supplied: false };

  it('leaves the gates out of the effects', () => {
    expect(effectPairs(chalice)).toEqual([[34, 2]]);
  });

  it('draws a face only where it has something on it', () => {
    expect(itemFaces(chalice, inputs)).toEqual(['stats', 'get']);
    expect(itemFaces(chalice, { ...inputs, supplied: true })).toEqual(['stats', 'get', 'auto']);
    expect(itemFaces({ id: 1, name: 'pebble', encumbrance: 1 }, inputs)).toEqual([]);
  });

  it('counts each place the Get face names', () => {
    expect(waysToGet(chalice, [])).toBe(1);
    expect(waysToGet({ ...chalice, shops: ['Brass House Shop', 'Silver House Shop'] }, [])).toBe(3);
  });
});
