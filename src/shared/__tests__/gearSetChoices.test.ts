import { describe, expect, it } from 'vitest';

import type { CarriedItem } from '../character';
import { wireItem } from '../entities';
import { gearSetChoices, gearSetChoicesFor, weaponsIn } from '../gearSetChoices';

const item = (over: Partial<CarriedItem> & { name: string }): CarriedItem => ({
  ...wireItem(over.name),
  ...over
});

/*
 * What the Gear page's slots offer. A name is offered once however many
 * copies the pack holds, and only where something says which slot it goes in.
 */
describe('what an equipment set can name', () => {
  it('lists worn and carried items that go in a slot, each name once', () => {
    const found = gearSetChoices([
      item({ name: 'sash of the learned', slot: 'Waist', equipped: true }),
      item({ name: 'trollskin belt', realmSlot: 'Waist' }),
      item({ name: 'gold ring', realmSlot: 'Finger' }),
      item({ name: 'gold ring', slot: 'Finger', equipped: true }),
      item({ name: 'rope' })
    ]);
    expect(found).toEqual([
      { name: 'sash of the learned', slot: 'Waist', worn: true },
      { name: 'trollskin belt', slot: 'Waist', worn: false },
      { name: 'gold ring', slot: 'Finger', worn: true }
    ]);
  });

  it('reads a two-handed weapon as the weapon hand', () => {
    const [pike] = gearSetChoices([item({ name: 'pike', slot: 'Two handed', equipped: true })]);
    expect(pike?.slot).toBe('Weapon Hand');
  });

  it('offers a monster row the weapons alone, worn or carried', () => {
    const listed = [
      item({ name: 'ethereal dagger', slot: 'Weapon Hand', equipped: true }),
      item({ name: 'aegis shield', slot: 'Off-Hand', equipped: true }),
      item({ name: 'wicked bone scythe', realmSlot: 'Weapon Hand' })
    ];
    expect(weaponsIn(gearSetChoicesFor(listed, [], null))).toEqual([
      'ethereal dagger',
      'wicked bone scythe'
    ]);
    expect(weaponsIn(gearSetChoicesFor(null, [], null))).toEqual([]);
    expect(weaponsIn(null)).toEqual([]);
  });

  it('answers null for an unlisted inventory, and still places the saved names', () => {
    const realm = {
      itemsNamed: (names: readonly string[]): Record<string, { slot?: string }> =>
        names.includes('nexus spear') ? { 'nexus spear': { slot: 'Weapon Hand' } } : {}
    };
    expect(gearSetChoicesFor(null, ['nexus spear', 'mystery orb'], realm)).toEqual({
      carried: null,
      unplaced: [],
      slots: { 'nexus spear': 'Weapon Hand' }
    });
    expect(gearSetChoicesFor([], [], realm)).toEqual({ carried: [], unplaced: [], slots: {} });
  });

  it('keeps the name of a listed item no slot is known for', () => {
    const listed = [item({ name: 'gold ring', realmSlot: 'Finger' }), item({ name: 'odd charm' })];
    expect(gearSetChoicesFor(listed, ['odd charm'], null).unplaced).toEqual(['odd charm']);
  });

  it('places a saved name by the pack’s own row over the realm’s', () => {
    const realm = { itemsNamed: () => ({ flail: { slot: 'Weapon Hand' } }) };
    const listed = [item({ name: 'flail', realmSlot: 'Off-Hand' })];
    expect(gearSetChoicesFor(null, ['flail'], realm).slots).toEqual({ flail: 'Weapon Hand' });
    expect(gearSetChoicesFor(listed, ['flail'], realm).slots).toEqual({ flail: 'Off-Hand' });
  });
});
