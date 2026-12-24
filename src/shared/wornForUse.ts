/**
 * The commands that put a carried item on for its `use` and put back what it
 * took the place of: a bless weapon into the hand (`offRoundSteps`, todo 42)
 * or bless armour into its own slot. `UseCommand` refuses either while it is
 * not worn (`You do not have <item> equipped.`). One plan for `AutoInvoke`,
 * which sends it, and Auto Choose Blessings, which prices it. See
 * `mudengine-automation` › parts/recovery.md, *A weapon that blesses is
 * chosen, and pays the spell's mana*.
 */
import type { CarriedItem } from './character';
import {
  equip,
  heldWeapon,
  offRoundSteps,
  unequip,
  type HandsOf,
  type OffRoundSteps
} from './gear';
import { OFF_HAND, placesOf, sameItem } from './items';

/** What the plan needs to know of an item: its hands and the slot it is worn in. */
export interface WornReads {
  handsOf: HandsOf;
  /** The slot an item goes in, as `Errands.gearSlotOf` reads it; null unknown. */
  slotOf(name: string): string | null;
}

/**
 * What the plan does with the weapon hand: leaves its weapon there, wields the
 * item in its place, or empties it because the item goes in the off-hand and
 * the weapon takes two hands.
 */
export type HandUse = 'keeps' | 'wields' | 'empties';

/** The plan, and what it does with the weapon hand meanwhile. */
export interface UseFromPack extends OffRoundSteps {
  hand: HandUse;
}

/** The plan for a carried item that must be worn to be used, or null where there is none. */
export function useFromPackSteps(
  item: string,
  weapon: boolean,
  items: readonly CarriedItem[],
  reads: WornReads
): UseFromPack | null {
  if (!weapon) return wornForUseSteps(item, items, reads);
  const steps = offRoundSteps(item, null, items, reads.handsOf);
  return steps === null ? null : { ...steps, hand: 'wields' };
}

/**
 * Armour in the pack: worn, used, and what was in its slot worn again.
 *
 * `wear` takes a free place of the slot, else takes off what is in the first
 * place and goes there (`EquipCommand.Execute`). So a slot of one place is
 * `wear`, `use`, `wear` the old item. A slot of two places with both worn
 * (rings, wrists) does not say which is the first, so one comes off by name,
 * the item goes in its place and comes off again before the old one goes
 * back. With a place free nothing is taken off, and the item stays on.
 *
 * An off-hand item under a two-handed weapon needs the weapon off first, and
 * has to come off again before the weapon goes back. The server refuses both
 * ways round (Festus, 2026-12-23): `You may not wear an off-hand item while
 * you have a 2-handed weapon readied.` and `You may not ready a 2-handed
 * weapon with your large silvery cross worn!`
 *
 * Null where the slot is unknown, or where any worn item's slot is unknown (it
 * could be the one `wear` takes off).
 */
function wornForUseSteps(
  item: string,
  items: readonly CarriedItem[],
  reads: WornReads
): UseFromPack | null {
  const carried = items.find((each) => sameItem(each.name, item));
  if (carried === undefined) return null;
  const use = `use ${carried.name}`;
  if (carried.equipped)
    return { commands: [use], useAt: 0, putBack: null, kept: [], hand: 'keeps' };

  const slot = reads.slotOf(carried.name)?.toLowerCase() ?? null;
  if (slot === null) return null;
  const worn = items.filter((each) => each.equipped);
  const slots = worn.map((each) => reads.slotOf(each.name)?.toLowerCase() ?? null);
  if (slots.includes(null)) return null;
  const on = equip(carried.name);
  /** `old` off by name, the item on for its `use` and off again, `old` back on. */
  const inPlaceOf = (old: string): Pick<OffRoundSteps, 'commands' | 'useAt' | 'putBack'> => ({
    commands: [unequip(old), on, use, unequip(carried.name), equip(old)],
    useAt: 2,
    putBack: old
  });
  const held = slot === OFF_HAND.toLowerCase() ? heldWeapon(items) : undefined;
  if (held !== undefined && reads.handsOf(held.name) === 2)
    return { ...inPlaceOf(held.name), kept: [held.name], hand: 'empties' };

  const inSlot = worn.filter((_, index) => slots[index] === slot);
  if (inSlot.length < placesOf(slot))
    return { commands: [on, use], useAt: 1, putBack: null, kept: [], hand: 'keeps' };
  const old = inSlot[0];
  if (old === undefined) return null;
  // Every item in the slot is kept: a `remove` refused (a cursed ring) leaves
  // the slot full, and the `wear` then takes off whichever is in the first place.
  const kept = inSlot.map((each) => each.name);
  return inSlot.length === 1
    ? {
        commands: [on, use, equip(old.name)],
        useAt: 1,
        putBack: old.name,
        kept,
        hand: 'keeps'
      }
    : { ...inPlaceOf(old.name), kept, hand: 'keeps' };
}
