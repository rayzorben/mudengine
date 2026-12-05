import { describe, expect, it } from 'vitest';

import {
  backstabWeapon,
  backstabWorth,
  derivedBackstabWeapon,
  weaponBackstabs,
  withBackstabWeapon
} from '../backstab';
import type { CarriedItem } from '../character';
import { wireItem } from '../entities';
import {
  NO_PLACE,
  UNKNOWN_WEARER,
  displacedBy,
  kitFor,
  wornBefore,
  type GearSet,
  type GearSituation
} from '../gear';
import { OFF_HAND, WEAPON_HAND } from '../items';

const weapon = (
  name: string,
  min: number,
  max: number,
  kind: number,
  over: Partial<CarriedItem> = {}
): CarriedItem => ({
  ...wireItem(name),
  kind: 'weapon',
  weapon: { min, max, kind },
  ...over
});

describe('which weapons backstab', () => {
  it('follows Item.CanBackstab: one-handed sharp, or any backstab row', () => {
    expect(weaponBackstabs({ weapon: { kind: 2 } })).toBe(true);
    expect(weaponBackstabs({ weapon: { kind: 0 } })).toBe(false);
    // A negative accuracy row still lets it backstab (`longsword` 116 −10, Paradigm).
    expect(weaponBackstabs({ weapon: { kind: 3 }, abilities: [[116, -10]] })).toBe(true);
    expect(weaponBackstabs({ weapon: {} })).toBeNull();
  });
});

describe('the backstab weapon', () => {
  const none = (): boolean => false;

  it('scores the blow’s range and half the backstab damage rows', () => {
    expect(backstabWorth(weapon('stiletto', 6, 16, 2))).toBe(22);
    expect(
      backstabWorth(
        weapon('kris', 4, 10, 2, {
          abilities: [
            [117, 4],
            [118, 8]
          ]
        })
      )
    ).toBe(20);
    expect(backstabWorth(wireItem('rope'))).toBeNull();
  });

  it('picks the best the character may wield and the server has not refused', () => {
    const pack = [
      weapon('club', 20, 40, 0),
      weapon('stiletto', 6, 16, 2),
      weapon('kris', 4, 10, 2, {
        abilities: [
          [117, 4],
          [118, 8]
        ]
      }),
      weapon('royal dirk', 10, 30, 2, { classes: [99] }),
      weapon('voidstar', 12, 32, 2)
    ];
    const ninja = { ...UNKNOWN_WEARER, classId: 7 };
    expect(backstabWeapon(pack, ninja, none)?.name).toBe('voidstar');
    expect(backstabWeapon(pack, ninja, (name) => name === 'voidstar')?.name).toBe('stiletto');
    // Unknown class refuses nothing.
    expect(backstabWeapon(pack, UNKNOWN_WEARER, (name) => name === 'voidstar')?.name).toBe(
      'royal dirk'
    );
  });

  it('breaks a tie on the backstab accuracy row', () => {
    const pack = [
      weapon('a', 5, 10, 2, { abilities: [[116, -5]] }),
      weapon('b', 5, 10, 2, { abilities: [[116, 5]] })
    ];
    expect(backstabWeapon(pack, UNKNOWN_WEARER, none)?.name).toBe('b');
  });

  it('is none where nothing carried backstabs', () => {
    expect(backstabWeapon([weapon('club', 20, 40, 0)], UNKNOWN_WEARER, none)).toBeNull();
  });
});

describe('laying the backstab weapon into the sets', () => {
  const slotOf = (name: string): string | null =>
    name.endsWith('shield') ? OFF_HAND : name === 'boots' ? 'Feet' : WEAPON_HAND;
  const still: GearSituation = {
    moving: false,
    resting: null,
    meditating: false,
    fighting: false,
    backstab: false,
    target: null
  };

  it('adds the backstab set alone, and the weapon held before goes back as what it took off', () => {
    const sets: GearSet[] = [{ name: 'Moving', when: 'moving', mob: '', wear: ['boots'] }];
    const laid = withBackstabWeapon(sets, { set: 'stab', item: 'stiletto' });
    expect(laid).toEqual([
      ...sets,
      { name: 'stab', when: 'backstab', mob: '', wear: ['stiletto'] }
    ]);
    const pack: CarriedItem[] = [
      weapon('broadsword', 4, 14, 0, { equipped: true, slot: WEAPON_HAND }),
      { ...wireItem('boots'), equipped: true, slot: 'Feet' },
      weapon('stiletto', 6, 16, 2)
    ];
    const stabbing = { ...still, backstab: true };
    expect([...kitFor(laid, stabbing, slotOf).values()]).toEqual(['stiletto']);
    const before = wornBefore([], pack, displacedBy(laid, stabbing, pack, slotOf));
    expect(before).toEqual([{ slot: WEAPON_HAND.toLowerCase(), item: 'broadsword' }]);
    const base = before.map((each) => each.item);
    expect([...kitFor(laid, still, slotOf, NO_PLACE, undefined, base).values()]).toEqual([
      'broadsword'
    ]);
  });

  it('leaves a written backstab set and an absent weapon alone', () => {
    const written: GearSet[] = [{ name: 'Stab', when: 'backstab', mob: '', wear: ['dagger'] }];
    expect(withBackstabWeapon(written, { set: 'stab', item: 'stiletto' })).toBe(written);
    expect(withBackstabWeapon([], null)).toEqual([]);
  });

  it('frees the base’s off-hand for a two-handed overlay weapon', () => {
    const sets: GearSet[] = [{ name: 'Stab', when: 'backstab', mob: '', wear: ['pike'] }];
    const base = ['sword', 'tower shield'];
    const hands = (name: string): 1 | 2 | null => (name === 'pike' ? 2 : 1);
    const kit = kitFor(sets, { ...still, backstab: true }, slotOf, NO_PLACE, hands, base);
    expect(kit.get(WEAPON_HAND.toLowerCase())).toBe('pike');
    expect(kit.has(OFF_HAND.toLowerCase())).toBe(false);
    expect(kitFor(sets, still, slotOf, NO_PLACE, hands, base).get(OFF_HAND.toLowerCase())).toBe(
      'tower shield'
    );
  });
});

describe('the derived backstab weapon', () => {
  const dagger: CarriedItem = {
    ...wireItem('dagger'),
    kind: 'weapon',
    weapon: { min: 1, max: 4, speed: 1000, kind: 2 }
  };
  const none = (): boolean => false;

  it('is derived only where the player wrote no backstab set', () => {
    const written: GearSet[] = [{ name: 'Stab', when: 'backstab', mob: '', wear: ['knife'] }];
    expect(derivedBackstabWeapon([], [dagger], UNKNOWN_WEARER, none)).toBe(dagger);
    expect(derivedBackstabWeapon(written, [dagger], UNKNOWN_WEARER, none)).toBeNull();
  });
});
