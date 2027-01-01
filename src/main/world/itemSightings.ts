/**
 * A lookup's two answers about where its items have been: the rooms each was
 * seen in (`itemSeen`) and the players seen wearing it (`itemWorn`). An answer
 * with nothing in it is left off.
 */
import type { PlayerRegistry } from '../../shared/players';
import type { WorldItem, WorldLookup } from '../../shared/world';
import type { SeenWorld } from './itemMatch';
import { itemSeen, type SeenRecords } from './itemSeen';
import { itemWorn } from './itemWorn';

export function itemSightings(
  items: readonly Pick<WorldItem, 'id' | 'name'>[],
  records: SeenRecords,
  players: PlayerRegistry,
  world: SeenWorld
): Pick<WorldLookup, 'seen' | 'worn'> {
  const seen = itemSeen(items, records, world);
  const worn = itemWorn(items, Object.values(players), world);
  return {
    ...(Object.keys(seen).length > 0 ? { seen } : {}),
    ...(Object.keys(worn).length > 0 ? { worn } : {})
  };
}
