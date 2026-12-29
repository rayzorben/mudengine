import { describe, expect, it } from 'vitest';

import type { CarriedItem } from '../character';
import { wireItem } from '../entities';
import {
  equipAllPlan,
  equipOnePlan,
  offRoundPlan,
  restorePlan,
  swapPlan,
  wearPlan,
  type Loadout
} from '../gear';
import { packHandsOf } from '../hands';
import { OFF_HAND, WEAPON_HAND } from '../items';

/*
 * The server's rule for the two hands, in every plan that wears something for
 * one: Soul's scythe, dagger and shield on MajorBBS (OCI, 2026-12-29 15:13:25
 * UTC), `You may not wear an off-hand item while you have a 2-handed weapon
 * readied.`
 */
const item = (name: string, realmSlot: string, hands?: 1 | 2): CarriedItem => ({
  ...wireItem(name),
  realmSlot,
  ...(hands === undefined ? {} : { weapon: { min: 1, max: 2, hands } })
});
const scythe = item('wicked bone scythe', WEAPON_HAND, 2);
const dagger = item('ethereal dagger', WEAPON_HAND, 1);
const shield = item('aegis shield', OFF_HAND);
const on = (carried: CarriedItem, slot = carried.realmSlot ?? null): CarriedItem => ({
  ...carried,
  slot,
  equipped: true
});
const saved = (...held: CarriedItem[]): Loadout =>
  held.map(({ name, realmSlot }) => ({ slot: realmSlot ?? '', item: name, at: 0, locked: null }));

describe('the hands a pack shows', () => {
  it('reads the realm’s row, else the listing’s Two handed, else nothing', () => {
    const listed = wireItem('demonic pitchfork', { slot: 'Two handed', equipped: true });
    const hands = packHandsOf([scythe, dagger, listed, wireItem('odd club')]);
    expect(['wicked bone scythe', 'ethereal dagger', 'demonic pitchfork'].map(hands)).toEqual([
      2, 1, 2
    ]);
    expect(hands('odd club')).toBeNull();
  });
});

describe('re-equipping the saved gear', () => {
  it('wields the one-hander ahead of the shield, over a two-hander in hand', () => {
    const plan = restorePlan(saved(shield, dagger), [on(scythe), shield, dagger]);
    expect(plan.commands).toEqual(['wear ethereal dagger', 'wear aegis shield']);
    expect(plan.clashes).toEqual([]);
  });

  it('leaves the shield off, and lists it, where the saved weapon is the two-hander', () => {
    const plan = restorePlan(saved(shield, scythe), [scythe, shield]);
    expect(plan.commands).toEqual(['wear wicked bone scythe']);
    expect(plan.clashes).toEqual([{ item: 'aegis shield', holds: 'wicked bone scythe' }]);
  });

  it('never leaves the character bare-handed for a shield', () => {
    const plan = restorePlan(saved(shield, dagger), [on(scythe), shield]);
    expect(plan.commands).toEqual([]);
    expect(plan.missing).toEqual(['ethereal dagger']);
    expect(plan.clashes).toEqual([{ item: 'aegis shield', holds: 'wicked bone scythe' }]);
  });
});

describe('a gear set naming a two-hander and an off-hand item', () => {
  // Issue 24: Entreri's Default set sent the refused `wear` every half minute.
  const kit = new Map([
    ['weapon hand', scythe.name],
    ['off-hand', shield.name]
  ]);
  const handsOf = packHandsOf([scythe]);

  it('leaves on whichever is on, and lists the other', () => {
    const shielded = swapPlan(kit, [scythe, on(shield)], 10, handsOf);
    expect(shielded.commands).toEqual([]);
    expect(shielded.clashes).toEqual([{ item: 'wicked bone scythe', holds: 'aegis shield' }]);
    const wielding = swapPlan(kit, [on(scythe), shield], 10, handsOf);
    expect(wielding.commands).toEqual([]);
    expect(wielding.clashes).toEqual([{ item: 'aegis shield', holds: 'wicked bone scythe' }]);
  });

  it('wields the two-hander with neither on', () => {
    expect(swapPlan(kit, [scythe, shield], 10, handsOf).commands).toEqual([
      'wear wicked bone scythe'
    ]);
  });
});

describe('one item asked for by name', () => {
  it('takes the two-hander off for a shield, and the shield off for a two-hander', () => {
    expect(equipOnePlan('aegis shield', [on(scythe), shield, dagger]).commands).toEqual([
      'remove wicked bone scythe',
      'wear aegis shield'
    ]);
    expect(equipOnePlan('wicked bone scythe', [scythe, on(shield), on(dagger)]).commands).toEqual([
      'remove aegis shield',
      'wear wicked bone scythe'
    ]);
  });

  it('is one command where the other hand is not in the way', () => {
    expect(equipOnePlan('aegis shield', [shield, on(dagger)]).commands).toEqual([
      'wear aegis shield'
    ]);
    expect(equipOnePlan('ethereal dagger', [on(scythe), dagger]).commands).toEqual([
      'wear ethereal dagger'
    ]);
  });
});

describe('the other plans', () => {
  it('equips all without a two-hander over a worn shield', () => {
    const plan = equipAllPlan([on(dagger), on(shield), scythe], () => true, 10);
    expect(plan.commands).toEqual([]);
    expect(plan.clashes).toEqual([{ item: 'wicked bone scythe', holds: 'aegis shield' }]);
  });

  it('wears a bought one-hander ahead of the shield bought before it', () => {
    const wanted = [
      { name: 'aegis shield', replaces: null, hands: null },
      { name: 'ethereal dagger', replaces: null, hands: 1 as const }
    ];
    expect(wearPlan(wanted, [on(scythe), shield, dagger]).commands).toEqual([
      'wear ethereal dagger',
      'wear aegis shield'
    ]);
  });

  it('takes a two-hander used between rounds off again for the shield, with no weapon to go back', () => {
    const pack = [scythe, on(shield)];
    expect(offRoundPlan('wicked bone scythe', 'beholder', pack, packHandsOf(pack))).toEqual([
      'remove aegis shield',
      'wear wicked bone scythe',
      'use wicked bone scythe beholder',
      'remove wicked bone scythe',
      'wear aegis shield'
    ]);
  });
});
