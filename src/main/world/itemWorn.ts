/**
 * Who was wearing each item a lookup names, from the last look at each player
 * the session knows (`PlayerRecord.equipment`), newest look first. See
 * `mudengine-world` › `parts/lore.md` › *Who wears an item is the last look at
 * each player*.
 */
import type { ItemWorn } from '../../shared/itemSeen';
import type { PlayerRecord } from '../../shared/players';
import type { WorldItem } from '../../shared/world';
import { itemMatcher, type SeenWorld } from './itemMatch';

/** Each item's wearers, by its row; an item nobody was seen wearing has no key. */
export function itemWorn(
  items: readonly Pick<WorldItem, 'id' | 'name'>[],
  players: readonly PlayerRecord[],
  world: SeenWorld
): Record<number, ItemWorn[]> {
  const out: Record<number, ItemWorn[]> = {};
  if (items.length === 0) return out;
  const idsFor = itemMatcher(items, world);
  for (const player of players) {
    if (player.equipment === null || player.equipmentAt === null) continue;
    // Two of one ring is one wearer.
    const ids = new Set(player.equipment.flatMap((item) => idsFor(item.name)));
    for (const id of ids) {
      (out[id] ??= []).push({
        name: player.name,
        at: player.equipmentAt,
        level: player.level,
        className: player.className,
        gang: player.gang,
        online: player.online
      });
    }
  }
  for (const worn of Object.values(out)) worn.sort((a, b) => b.at - a.at);
  return out;
}
