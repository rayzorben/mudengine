import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type CarriedItem, type CharacterState } from '../../../shared/character';
import type { MobEntity } from '../../../shared/entities';
import { UNKNOWN_WEARER, type Wearer } from '../../../shared/gear';
import { WEAPON_HAND } from '../../../shared/items';
import type { Errands } from '../Errands';
import { handReach } from '../weaponReach';

/*
 * Festus, a level 47 Paladin on Paradigm, 2026-11-01: a big crowned spider
 * (`Magical 4`), a golden sickle in hand (`Magical 2`), Darkbane (`Magical 5`,
 * `MinLevel 50`, Warrior, Paladin, Missionary) and an ethereal dagger
 * (`Magical 5`, `MinLevel 40`) in the pack. Rows from the realm conversion;
 * the death in `logs/2026-11-01_06-08-34_festus.log:700-2195`.
 */
const MAGICAL = 28;
const weapon = (name: string, rows: Partial<CarriedItem>, equipped = false): CarriedItem => ({
  name,
  source: 'mdb',
  slot: equipped ? WEAPON_HAND : null,
  equipped,
  charges: null,
  kind: 'weapon',
  ...rows
});
const sickle = weapon('golden sickle', { abilities: [[MAGICAL, 2]] }, true);
const darkbane = weapon('Darkbane', {
  abilities: [[MAGICAL, 5]],
  minLevel: 50,
  classes: [1, 3, 6]
});
const dagger = weapon('ethereal dagger', { abilities: [[MAGICAL, 5]], minLevel: 40 });

const spider = { abilities: [[MAGICAL, 4]], source: 'mdb' } as unknown as MobEntity;
const base = structuredClone(EMPTY_CHARACTER);
const festus: CharacterState = {
  ...base,
  inventory: { ...base.inventory, items: [sickle, darkbane, dagger], listedAt: 1 },
  room: {
    ...base.room,
    occupants: [
      {
        name: 'big crowned spider',
        kind: 'mob',
        mob: spider
      } as CharacterState['room']['occupants'][number]
    ]
  }
};

const paladin: Wearer = { ...UNKNOWN_WEARER, classId: 3, level: 47 };

function hands(wearer: Wearer, refused: readonly string[] = []) {
  const errands = {
    capabilities: () => ({ abilities: [] }),
    wearer: () => wearer
  } as unknown as Pick<Errands, 'capabilities' | 'wearer'>;
  return handReach(
    errands,
    () => undefined,
    () => ({
      reads: { wearing: () => ({ worn: [] }), attacks: () => [] } as never,
      hands: {
        refusesWield: (name: string) => refused.includes(name),
        wieldFor: () => undefined,
        ownWeapon: () => null,
        keepFor: () => undefined
      }
    })
  );
}

function reach(wearer: Wearer, refused: readonly string[] = []) {
  return hands(wearer, refused).reach;
}

describe('handReach', () => {
  it('takes up the ethereal dagger, not Darkbane, for a level 47 Paladin', () => {
    expect(reach(paladin)(festus, 'big crowned spider', true, null)).toEqual({
      kind: 'swap',
      weapon: 'ethereal dagger'
    });
  });

  /*
   * Yang on OmniverseBBS, 2026-12-24 20:02 UTC, rows from the MajorMUD world
   * file: `no weapon you carry can hurt spectral knight` with this pack.
   */
  it('takes up the enchanted dagger for the spectral knight on MajorMUD', () => {
    const staff = weapon('oaken staff', { abilities: [[86, 1]] }, true);
    const enchanted = weapon('enchanted dagger', {
      abilities: [
        [116, -20],
        [158, 3]
      ],
      minLevel: 30
    });
    const yang: CharacterState = {
      ...festus,
      inventory: { ...festus.inventory, items: [staff, enchanted] },
      room: {
        ...festus.room,
        occupants: [
          {
            name: 'spectral knight',
            kind: 'mob',
            mob: {
              abilities: [
                [3, 150],
                [158, 3]
              ],
              source: 'mdb'
            } as unknown as MobEntity
          } as CharacterState['room']['occupants'][number]
        ]
      }
    };
    expect(reach({ ...UNKNOWN_WEARER, level: 47 })(yang, 'spectral knight', false, null)).toEqual({
      kind: 'swap',
      weapon: 'enchanted dagger'
    });
  });

  // Positive control: a character the realm lets wield Darkbane is offered it first.
  it('offers Darkbane at level 50', () => {
    expect(reach({ ...paladin, level: 50 })(festus, 'big crowned spider', true, null)).toEqual({
      kind: 'swap',
      weapon: 'Darkbane'
    });
  });

  // Unknown never refuses: a character whose sheet is unread is offered Darkbane.
  it('offers Darkbane while the sheet is unread', () => {
    expect(reach(UNKNOWN_WEARER)(festus, 'big crowned spider', true, null)).toEqual({
      kind: 'swap',
      weapon: 'Darkbane'
    });
  });

  it('passes over a weapon the server refused, whatever the rows say', () => {
    expect(
      reach({ ...paladin, level: 50 }, ['Darkbane'])(festus, 'big crowned spider', true, null)
    ).toEqual({ kind: 'swap', weapon: 'ethereal dagger' });
  });

  it('cannot when every weapon that would hurt it is ruled out', () => {
    expect(reach(paladin, ['ethereal dagger'])(festus, 'big crowned spider', true, null)).toEqual({
      kind: 'cannot'
    });
  });

  /*
   * The hand and the weapons the character may wield are kept while the pack,
   * the spells up and the character's own rows are the objects they were.
   */
  it('asks what the server refused on each ask, on a state it has read before', () => {
    const refused: string[] = [];
    const ask = reach({ ...paladin, level: 50 }, refused);
    expect(ask(festus, 'big crowned spider', true, null)).toEqual({
      kind: 'swap',
      weapon: 'Darkbane'
    });
    refused.push('Darkbane');
    expect(ask(festus, 'big crowned spider', true, null)).toEqual({
      kind: 'swap',
      weapon: 'ethereal dagger'
    });
  });

  it('reads the spells up again once the realm that names them is there', () => {
    let realm: { spellNamed: () => { abilities: [] } } | undefined;
    const errands = {
      capabilities: () => ({ abilities: [] }),
      wearer: () => paladin
    } as unknown as Pick<Errands, 'capabilities' | 'wearer'>;
    const ask = handReach(
      errands,
      () => realm as never,
      () => ({
        reads: { wearing: () => ({ worn: [] }), attacks: () => [] } as never,
        hands: {
          refusesWield: () => false,
          wieldFor: () => undefined,
          ownWeapon: () => null,
          keepFor: () => undefined
        }
      })
    ).reach;
    const blessed: CharacterState = {
      ...festus,
      buffs: [{ spell: 'bless', by: null, appliedAt: 0 }]
    };
    // A spell no realm names may grant hit magic: unknown, never a refusal.
    expect(ask(blessed, 'big crowned spider', true, null)).toEqual({ kind: 'unknown' });
    realm = { spellNamed: () => ({ abilities: [] }) };
    expect(ask(blessed, 'big crowned spider', true, null)).toEqual({
      kind: 'swap',
      weapon: 'ethereal dagger'
    });
  });

  it('reads the character again once a part its rows are read from has moved', () => {
    let wearer = paladin;
    const errands = {
      capabilities: () => ({ abilities: [] }),
      wearer: () => wearer
    } as unknown as Pick<Errands, 'capabilities' | 'wearer'>;
    const ask = handReach(
      errands,
      () => undefined,
      () => ({
        reads: { wearing: () => ({ worn: [] }), attacks: () => [] } as never,
        hands: {
          refusesWield: () => false,
          wieldFor: () => undefined,
          ownWeapon: () => null,
          keepFor: () => undefined
        }
      })
    ).reach;
    expect(ask(festus, 'big crowned spider', true, null)).toEqual({
      kind: 'swap',
      weapon: 'ethereal dagger'
    });
    // Level 50, on a sheet that is another object: Darkbane may be wielded now.
    wearer = { ...paladin, level: 50 };
    const trained: CharacterState = { ...festus, progress: { ...festus.progress, level: 50 } };
    expect(ask(trained, 'big crowned spider', true, null)).toEqual({
      kind: 'swap',
      weapon: 'Darkbane'
    });
  });
});

/*
 * A monster row's weapon (`MobRule.wield`): put in hand over what the reach
 * would choose, or a reason it stays in the pack, from one answer.
 */
describe("handReach and a monster row's weapon", () => {
  const SPIDER = 'big crowned spider';

  it("takes the row's weapon over the one the reach would choose", () => {
    const level50 = hands({ ...paladin, level: 50 });
    expect(level50.reach(festus, SPIDER, true, null)).toEqual({ kind: 'swap', weapon: 'Darkbane' });
    expect(level50.reach(festus, SPIDER, false, 'Ethereal Dagger')).toEqual({
      kind: 'swap',
      weapon: 'ethereal dagger'
    });
    expect(level50.rowDecline(festus, SPIDER, 'ethereal dagger')).toBeNull();
  });

  it('says why the row weapon stays in the pack', () => {
    const bronze = weapon('bronze sickle', { abilities: [[MAGICAL, 2]] });
    const packed: CharacterState = {
      ...festus,
      inventory: { ...festus.inventory, items: [...festus.inventory.items, bronze] }
    };
    expect(hands(paladin).rowDecline(packed, SPIDER, 'nexus spear')).toBe('missing');
    const shielded = {
      ...packed,
      inventory: {
        ...packed.inventory,
        items: [
          ...packed.inventory.items,
          { ...bronze, name: 'aegis shield', kind: 'armour' as const }
        ]
      }
    };
    expect(hands(paladin).rowDecline(shielded, SPIDER, 'aegis shield')).toBe('not-weapon');
    expect(hands(paladin).rowDecline(packed, SPIDER, 'Darkbane')).toBe('barred');
    expect(hands(paladin, ['ethereal dagger']).rowDecline(packed, SPIDER, 'ethereal dagger')).toBe(
      'refused'
    );
    expect(hands(paladin).rowDecline(packed, SPIDER, 'bronze sickle')).toBe('misses');
    // And the reach falls back to its own choice for each.
    expect(hands(paladin).reach(packed, SPIDER, true, 'Darkbane')).toEqual({
      kind: 'swap',
      weapon: 'ethereal dagger'
    });
  });

  it('says nothing while the pack is unread or the weapon is in hand', () => {
    const unread = { ...festus, inventory: { ...festus.inventory, listedAt: null } };
    expect(hands(paladin).rowDecline(unread, SPIDER, 'nexus spear')).toBeNull();
    expect(hands(paladin).rowDecline(festus, SPIDER, 'golden sickle')).toBeNull();
  });
});
