/**
 * The weapon hand and the off-hand, and the order things go on in them. The
 * server refuses both ways round and takes nothing off by itself: `You may not
 * wear an off-hand item while you have a 2-handed weapon readied.` and `You
 * may not ready a 2-handed weapon with your large silvery cross worn!`. A
 * one-handed weapon worn over a two-hander does replace it, so it goes on
 * ahead of the off-hand item (Soul on MajorBBS, 2026-12-29 04:06:12 UTC).
 * Every plan that wears something for a hand asks `handsOrder` for the order, or
 * `otherHandInTheWay` for one item. See `mudengine-automation` › `parts/gear.md`.
 */
import type { CarriedItem } from './character';
import { keptByParts } from './keptByParts';
import { isTwoHandedWord, OFF_HAND, sameItem, sameSlot, WEAPON_HAND } from './items';

/** One hand or two, as the pack or the realm says; null unknown. */
export type HandsOf = (name: string) => 1 | 2 | null;

/**
 * Everything worn in a slot, two rings on the fingers. Compared by `Worn`
 * code: the listing prints a two-hander as `(Two handed)`, and Soul's trident
 * read as a bare hand (2026-11-28).
 */
export function wornAllIn(items: readonly CarriedItem[], slot: string): CarriedItem[] {
  return items.filter((item) => item.equipped && item.slot !== null && sameSlot(item.slot, slot));
}

/** What is in the weapon hand, or undefined while nothing listed says. */
export function heldWeapon(items: readonly CarriedItem[]): CarriedItem | undefined {
  return weaponOf(items);
}

/**
 * `heldWeapon` kept by the list it was asked of: the attack choice, the kit
 * and the reach each ask on every update, and the pack moves on few of them.
 * A list for each character the client runs, and the kits it tries on.
 */
const weaponOf = keptByParts(
  16,
  (items: readonly CarriedItem[]) => wornAllIn(items, WEAPON_HAND)[0]
);

/** `HandsOf` as the pack alone says: the realm's row joined onto the item, else the listing's `Two handed`. */
export function packHandsOf(items: readonly CarriedItem[]): HandsOf {
  return (name) => {
    const named = items.filter((item) => sameItem(item.name, name));
    const stated = named.find((item) => item.weapon?.hands !== undefined)?.weapon?.hands;
    if (stated !== undefined) return stated;
    return named.some((item) => item.slot !== null && isTwoHandedWord(item.slot)) ? 2 : null;
  };
}

/** What each hand holds, by name; null for an empty one. */
interface Hands {
  weapon: string | null;
  offHand: string | null;
}

function handsNow(items: readonly CarriedItem[]): Hands {
  return {
    weapon: heldWeapon(items)?.name ?? null,
    offHand: wornAllIn(items, OFF_HAND)[0]?.name ?? null
  };
}

/** What the other hand holds that must come off before an item of `hands` goes on in `slot`, or null. */
function inTheWay(slot: string, hands: 1 | 2 | null, held: Hands, handsOf: HandsOf): string | null {
  if (sameSlot(slot, WEAPON_HAND)) return hands === 2 ? held.offHand : null;
  if (!sameSlot(slot, OFF_HAND) || held.weapon === null) return null;
  return handsOf(held.weapon) === 2 ? held.weapon : null;
}

/** `inTheWay` of what the pack shows worn. */
export function otherHandInTheWay(
  slot: string,
  hands: 1 | 2 | null,
  items: readonly CarriedItem[],
  handsOf: HandsOf
): string | null {
  return inTheWay(slot, hands, handsNow(items), handsOf);
}

/** An item left in the pack because the other hand's, `holds`, stays on. */
export interface HandsClash {
  item: string;
  holds: string;
}

/**
 * What a plan may take off so the other hand's item goes on. `off-hand` never
 * takes a weapon off for a shield, which would leave the character fighting
 * with bare hands; `either` is for the one item asked for by name.
 */
export type HandsGive = 'none' | 'off-hand' | 'either';

/** One item to put on, and the slot it goes in ('' where nothing says). */
export interface HandsRow {
  slot: string;
  item: string;
}

/** One row in its turn, with what comes off ahead of it. */
export interface HandsStep<Row> {
  row: Row;
  off: string | null;
}

/**
 * The rows in the order the server takes them: weapons, then the rest as they
 * came, each with the other hand's item to take off first. A row whose other
 * hand may not be emptied is left out and listed.
 */
export function handsOrder<Row extends HandsRow>(
  rows: readonly Row[],
  items: readonly CarriedItem[],
  handsOf: HandsOf,
  gives: HandsGive
): { steps: HandsStep<Row>[]; clashes: HandsClash[] } {
  const isWeapon = (row: Row): boolean => sameSlot(row.slot, WEAPON_HAND);
  const steps: HandsStep<Row>[] = [];
  const clashes: HandsClash[] = [];
  let held = handsNow(items);
  for (const row of [...rows.filter(isWeapon), ...rows.filter((row) => !isWeapon(row))]) {
    const off = inTheWay(row.slot, handsOf(row.item), held, handsOf);
    const mayGo = gives === 'either' || (gives === 'off-hand' && isWeapon(row));
    if (off !== null && !mayGo) {
      clashes.push({ item: row.item, holds: off });
      continue;
    }
    steps.push({ row, off });
    if (isWeapon(row)) held = { weapon: row.item, offHand: off === null ? held.offHand : null };
    else if (sameSlot(row.slot, OFF_HAND))
      held = { weapon: off === null ? held.weapon : null, offHand: row.item };
  }
  return { steps, clashes };
}
