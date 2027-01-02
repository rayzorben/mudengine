/**
 * What an equipment set, or a monster row's Wield, can name: the items a
 * listed inventory holds that go in a slot, and where the realm puts a set's
 * own items. See `mudengine-settings` › `parts/pages.md`.
 */
import type { CarriedItem } from './character';
import { gearSlotOf, type SlotRealm } from './gear';
import { sameItem, slotNameOf, WEAPON_HAND } from './items';

/** A worn or carried item with the slot it goes in, as `WORN_SLOT` words it. */
export interface GearSetChoice {
  name: string;
  slot: string;
  worn: boolean;
}

/** The form's answer for one character. */
export interface GearSetChoices {
  /** The inventory's items that go in a slot; null while nobody has listed it. */
  carried: GearSetChoice[] | null;
  /** The listed items nothing gives a slot for: held, so a set naming one is not lacking it. */
  unplaced: string[];
  /** The slot of each asked name the realm or the pack can place, by the name as asked. */
  slots: Record<string, string>;
}

const word = (slot: string): string => slotNameOf(slot) ?? slot;

/**
 * Every item of a listed inventory that goes in a slot (`gearSlotOf`), each
 * name once and the worn copy over a carried one.
 */
export function gearSetChoices(items: readonly CarriedItem[]): GearSetChoice[] {
  const found: GearSetChoice[] = [];
  for (const item of items) {
    const slot = gearSlotOf([item], item.name, null);
    if (slot === null) continue;
    const choice = { name: item.name, slot: word(slot), worn: item.equipped };
    const at = found.findIndex((each) => sameItem(each.name, item.name));
    if (at === -1) found.push(choice);
    else if (found[at]?.worn !== true) found[at] = choice;
  }
  return found;
}

/** The weapons among the choices, by name; none while the inventory is unread. */
export function weaponsIn(choices: GearSetChoices | null): string[] {
  return (choices?.carried ?? [])
    .filter((choice) => choice.slot === WEAPON_HAND)
    .map((choice) => choice.name);
}

/**
 * The form's answer: the listed inventory, null where nobody has listed it,
 * and the slot of each name the saved sets wear that the pack or `realm` can
 * place.
 */
export function gearSetChoicesFor(
  listed: readonly CarriedItem[] | null,
  names: readonly string[],
  realm: SlotRealm | null | undefined
): GearSetChoices {
  const slots: Record<string, string> = {};
  for (const name of names) {
    const slot = gearSlotOf(listed ?? [], name, realm);
    if (slot !== null) slots[name] = word(slot);
  }
  const carried = listed === null ? null : gearSetChoices(listed);
  const unplaced = (listed ?? [])
    .map((item) => item.name)
    .filter((name) => !carried?.some((each) => sameItem(each.name, name)));
  return { carried, unplaced, slots };
}
