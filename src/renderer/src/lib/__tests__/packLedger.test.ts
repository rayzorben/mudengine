import { describe, expect, it } from 'vitest';

import type { CarriedItem, Inventory } from '@shared/character';
import { t } from '../i18n';
import { ledgerOf } from '../packLedger';
import { armourText } from '../stats';

const item = (name: string, more: Partial<CarriedItem> = {}): CarriedItem => ({
  name,
  source: 'wire',
  slot: null,
  equipped: false,
  charges: null,
  ...more
});

// Festus's `i` on OCI, 2026-12-05, cut down.
const inventory = {
  items: [
    item('star helm', { equipped: true, slot: 'Head', armour: { ac: 135, dr: 50 } }),
    item('Darkbane', { equipped: true, slot: 'Weapon Hand', weapon: { min: 16, max: 45 } }),
    item('token of Rhudaur'),
    item('anointed morningstar', { weapon: { min: 15, max: 39 } }),
    item('rope and grapple')
  ],
  keys: ['hydra key', 'brass house key'],
  listedAt: 1
} as unknown as Inventory;

describe('armourText', () => {
  it('reads armour class and damage resistance in the game units, a tenth of the realm figure', () => {
    expect(armourText(195, 25)).toBe(t('cards.hunting.item.armour', { ac: 19.5, dr: 2.5 }));
    expect(armourText(130, undefined)).toBe(t('cards.hunting.item.armour', { ac: 13, dr: 0 }));
  });

  it('is nothing for a thing with neither', () => {
    expect(armourText(undefined, undefined)).toBeNull();
    expect(armourText(0, 0)).toBeNull();
  });
});

describe('ledgerOf', () => {
  it('groups worn, carried, tokens and keys', () => {
    const ledger = ledgerOf(inventory, 'all', '');
    expect(ledger?.worn.map((one) => one.name)).toEqual(['star helm', 'Darkbane']);
    expect(ledger?.carried.map((one) => one.name)).toEqual([
      'anointed morningstar',
      'rope and grapple'
    ]);
    expect(ledger?.tokens.map((one) => one.name)).toEqual(['token of Rhudaur']);
    expect(ledger?.keys).toEqual(['hydra key', 'brass house key']);
  });

  it('shows only weapons, worn or carried, under Weapons', () => {
    const ledger = ledgerOf(inventory, 'weapons', '');
    expect(ledger?.worn.map((one) => one.name)).toEqual(['Darkbane']);
    expect(ledger?.carried.map((one) => one.name)).toEqual(['anointed morningstar']);
    expect(ledger?.keys).toEqual([]);
  });

  it('narrows every group by the find field, in any case', () => {
    const ledger = ledgerOf(inventory, 'all', 'HYDRA');
    expect(ledger).toEqual({ worn: [], carried: [], tokens: [], keys: ['hydra key'] });
  });

  it('shows alike things carried as one row with the count', () => {
    const many = { ...inventory, items: [...inventory.items, item('rope and grapple')] };
    const ledger = ledgerOf(many, 'carried', '');
    expect(ledger?.carried.map((one) => [one.name, one.count ?? 1])).toEqual([
      ['anointed morningstar', 1],
      ['rope and grapple', 2]
    ]);
  });

  it('is nothing until the pack has been listed', () => {
    expect(ledgerOf({ ...inventory, listedAt: null }, 'all', '')).toBeNull();
  });
});
