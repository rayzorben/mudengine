import { describe, expect, it } from 'vitest';

import {
  BODY,
  BODY_PLACES,
  choicesFor,
  filledFromWorn,
  layOut,
  missingFrom,
  replacedBy,
  setFor,
  situationsOf,
  withItem,
  withoutSet
} from '../gearSets';
import { GEAR_WHENS, type GearSet } from '@shared/gear';
import type { GearSetChoices } from '@shared/gearSetChoices';
import { WORN_SLOT } from '@shared/items';

/*
 * The equipment sets drawn on the body (the user, 2026-12-04). The form holds
 * names only, so which slot a name sits on, and what it replaces there, is
 * arithmetic over the inventory's reading and is checked here.
 */
const CHOICES: GearSetChoices = {
  carried: [
    { name: 'sash of the learned', slot: 'Waist', worn: true },
    { name: 'bone charm', slot: 'Neck', worn: true },
    { name: 'ruby ring', slot: 'Finger', worn: true },
    { name: 'gold ring', slot: 'Finger', worn: true },
    { name: 'trollskin belt', slot: 'Waist', worn: false },
    { name: 'sparkling pendant', slot: 'Neck', worn: false },
    { name: 'ring of warding', slot: 'Finger', worn: false }
  ],
  unplaced: ['odd charm'],
  slots: { 'nexus spear': 'Weapon Hand' }
};
const RESTING: GearSet = {
  name: 'Resting for HP',
  when: 'resting-hp',
  mob: '',
  wear: ['trollskin belt', 'sparkling pendant']
};
const tileOf = (laid: ReturnType<typeof layOut>, key: string) =>
  laid.tiles.find((tile) => tile.key === key);

describe('the body', () => {
  it('draws each slot as many times as it has places', () => {
    for (const [code, places] of BODY_PLACES) {
      expect(BODY.filter((place) => place.slot === WORN_SLOT[code])).toHaveLength(places);
    }
    expect(new Set(BODY.map((place) => place.key)).size).toBe(BODY.length);
  });
});

describe('the situations listed', () => {
  it('lists Default first and the rest in the order checked, then each monster once', () => {
    const sets: GearSet[] = [
      { name: 'Boss', when: 'fighting', mob: 'nasty sandworm', wear: ['nexus spear'] }
    ];
    const listed = situationsOf(sets, ['Nasty Sandworm', 'ice sorceress']);
    const own = GEAR_WHENS.filter((when) => when !== 'fighting');
    expect(listed.slice(0, own.length).map((each) => each.when)).toEqual([
      'default',
      'moving',
      'resting-mana',
      'resting-hp',
      'backstab'
    ]);
    // Every situation but a monster's is on the rail.
    expect(new Set(listed.slice(0, own.length).map((each) => each.when))).toEqual(new Set(own));
    expect(listed.slice(own.length)).toEqual([
      { when: 'fighting', mob: 'nasty sandworm' },
      { when: 'fighting', mob: 'ice sorceress' }
    ]);
  });

  it('finds the first set of a situation, and a monster set apart from the default one', () => {
    const plain: GearSet = { name: 'Default', when: 'default', mob: '', wear: ['plate boots'] };
    const boss: GearSet = { name: 'Boss', when: 'fighting', mob: 'Nasty Sandworm', wear: ['a'] };
    expect(setFor([plain, boss], { when: 'default', mob: '' })).toBe(plain);
    expect(setFor([plain, boss], { when: 'fighting', mob: 'nasty sandworm' })).toBe(boss);
    expect(setFor([plain, boss], { when: 'moving', mob: '' })).toBeUndefined();
  });

  it('names what the inventory lacks, and nothing off an unread inventory', () => {
    // `odd charm` is held, in no slot anything knows.
    expect(missingFrom(['trollskin belt', 'odd charm', 'sash of the mage'], CHOICES)).toEqual([
      'sash of the mage'
    ]);
    expect(missingFrom(['sash of the mage'], { carried: null, unplaced: [], slots: {} })).toEqual(
      []
    );
  });

  it('fills the default set’s empty slots from what is worn, and keeps what it names', () => {
    const own: GearSet = { name: 'Default', when: 'default', mob: '', wear: ['trollskin belt'] };
    const sets = [RESTING, own];
    const filled = filledFromWorn(sets, layOut(own.wear, CHOICES).tiles, 'Default');
    expect(filled[0]).toBe(RESTING);
    expect(filled[1]).toEqual({
      ...own,
      wear: ['trollskin belt', 'bone charm', 'ruby ring', 'gold ring']
    });
    // With no default set written, one is made from what is worn, head to feet.
    const made = filledFromWorn([RESTING], layOut([], CHOICES).tiles, 'Default');
    expect(made[1]).toEqual({
      name: 'Default',
      when: 'default',
      mob: '',
      wear: ['bone charm', 'sash of the learned', 'ruby ring', 'gold ring']
    });
  });
});

describe('a set laid over the body', () => {
  it('puts each item on its slot over what is worn there', () => {
    const laid = layOut(RESTING.wear, CHOICES);
    expect(tileOf(laid, 'Waist')).toMatchObject({
      item: 'trollskin belt',
      worn: 'sash of the learned'
    });
    expect(tileOf(laid, 'Neck')).toMatchObject({ item: 'sparkling pendant', worn: 'bone charm' });
    expect(tileOf(laid, 'Head')).toMatchObject({ item: null, worn: null });
    expect(laid.other).toEqual([]);
    expect(laid.read).toBe(true);
    expect(replacedBy(laid.tiles)).toEqual(['bone charm', 'sash of the learned']);
  });

  it('draws both worn rings, and a set ring that is worn on its own finger', () => {
    const laid = layOut(['gold ring'], CHOICES);
    expect(tileOf(laid, 'Finger')).toMatchObject({ item: null, worn: 'ruby ring' });
    expect(tileOf(laid, 'Finger/2')).toMatchObject({ item: 'gold ring', worn: 'gold ring' });
    // Already on, so nothing is replaced.
    expect(replacedBy(laid.tiles)).toEqual([]);
  });

  it('places a saved item the pack lacks by the realm’s slot, and lists one nothing places', () => {
    const laid = layOut(['nexus spear', 'mystery orb'], CHOICES);
    expect(tileOf(laid, 'Weapon Hand')?.item).toBe('nexus spear');
    expect(laid.other).toEqual(['mystery orb']);
  });

  it('keeps a half-typed name on the slot it is typed into', () => {
    const laid = layOut(['troll'], CHOICES, { key: 'Waist', item: 'troll' });
    expect(tileOf(laid, 'Waist')?.item).toBe('troll');
    expect(laid.other).toEqual([]);
  });

  it('says the inventory is unread, and still lists the set', () => {
    const laid = layOut(RESTING.wear, null);
    expect(laid.read).toBe(false);
    expect(laid.other).toEqual(RESTING.wear);
  });
});

describe('what a slot offers', () => {
  it('offers the carried items of that slot, less the set’s own and the one worn there', () => {
    const laid = layOut(RESTING.wear, CHOICES);
    const waist = tileOf(laid, 'Waist');
    const finger = tileOf(laid, 'Finger');
    if (waist === undefined || finger === undefined) throw new Error('the body lost a slot');
    // Its own item stays offered, so the field shows what it holds.
    expect(choicesFor(waist, RESTING.wear, CHOICES)).toEqual(['trollskin belt']);
    expect(choicesFor(finger, RESTING.wear, CHOICES)).toEqual(['gold ring', 'ring of warding']);
    expect(choicesFor(finger, ['ring of warding'], CHOICES)).toEqual(['gold ring']);
  });
});

describe('changing a set', () => {
  const at = { when: 'resting-hp', mob: '' } as const;

  it('makes the set on the first item, under the name given', () => {
    expect(withItem([], at, 'Resting for HP', null, 'trollskin belt')).toEqual([
      { name: 'Resting for HP', when: 'resting-hp', mob: '', wear: ['trollskin belt'] }
    ]);
  });

  it('replaces an item in place and appends a new one', () => {
    const swapped = withItem([RESTING], at, '', 'trollskin belt', 'silk sash');
    expect(swapped[0]?.wear).toEqual(['silk sash', 'sparkling pendant']);
    const added = withItem([RESTING], at, '', null, 'ring of warding');
    expect(added[0]?.wear).toEqual(['trollskin belt', 'sparkling pendant', 'ring of warding']);
    expect(added[0]?.name).toBe('Resting for HP');
  });

  it('drops the set with its last item, and leaves the others alone', () => {
    const moving: GearSet = { name: 'Moving', when: 'moving', mob: '', wear: ['padded boots'] };
    const one: GearSet = { ...RESTING, wear: ['trollskin belt'] };
    expect(withItem([moving, one], at, '', 'trollskin belt', '')).toEqual([moving]);
    expect(withoutSet([moving, RESTING, { ...RESTING, name: 'Second' }], at)).toEqual([moving]);
  });
});
