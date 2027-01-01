/**
 * The faces of an item's answer: Stats (what it is and does), Get (every way
 * to come by one), Seen (the rooms it was seen in and the players seen wearing
 * it) and Auto (what the client does with it unasked). Which exist for an
 * item, and how many ways the Get face lists. Pure. See
 * `mudengine-ui` › `parts/tables.md`.
 */
import { classesListed, useGateOf } from '@shared/gear';
import type { ItemRarity } from '@shared/rarity';
import type { WorldItem } from '@shared/world';

export type ItemFace = 'stats' | 'get' | 'seen' | 'auto';

/** In the order they are drawn. */
export const ITEM_FACES: readonly ItemFace[] = ['stats', 'get', 'seen', 'auto'];

/** An item's ability rows that are effects, the gates on who may use it left to the strip. */
export function effectPairs(item: Pick<WorldItem, 'abilities'>): Array<[number, number]> {
  return (item.abilities ?? []).filter(([id]) => useGateOf(id) === null);
}

/** How many places the Get face names: shops, monsters, scripts and where it lies. */
export function waysToGet(item: WorldItem): number {
  return (
    (item.shops?.length ?? 0) +
    (item.mobs?.length ?? 0) +
    (item.from?.length ?? 0) +
    (item.placed === undefined ? 0 : 1)
  );
}

/** What this card offers the character, beside what the realm says. */
export interface ItemFaceInputs {
  /** How many rooms it was seen in and players it was seen on. */
  sightings: number;
  rarity: ItemRarity | null;
  /** Whether *Acquire item* is offered. */
  acquirable: boolean;
  /** Whether the supplies controls are offered. */
  supplied: boolean;
}

/** The faces with something on them, in drawn order. */
export function itemFaces(item: WorldItem, inputs: ItemFaceInputs): ItemFace[] {
  const { sightings, rarity, acquirable, supplied } = inputs;
  const has: Record<ItemFace, boolean> = {
    stats:
      item.weapon !== undefined ||
      item.armour !== undefined ||
      item.uses !== undefined ||
      effectPairs(item).length > 0 ||
      classesListed(item).length > 0 ||
      (item.races ?? []).length > 0 ||
      rarity !== null,
    get:
      acquirable ||
      item.price !== undefined ||
      waysToGet(item) > 0 ||
      (rarity?.sources.length ?? 0) > 0,
    seen: sightings > 0,
    auto: supplied
  };
  return ITEM_FACES.filter((face) => has[face]);
}
