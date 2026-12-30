/**
 * The counter in the room the character stands in, read off the realm's
 * shop rows by the resolved room, never by a shop's name (thirteen rooms can
 * share one): the bank `AutoDeposit` deposits at, and the shop `AutoSell`
 * sells to. Nothing without the world database or a settled room.
 */
import type { SellCounterHere } from '../automation/AutoSell';
import type { Vault } from '../automation/Withdrawal';
import type { CharacterState } from '../../shared/character';
import { entityCandidates } from '../../shared/entities';
import { roomAddress, type RoomId, type WorldShop } from '../../shared/world';
import type { WorldGraph } from '../world/WorldGraph';

export type CounterWorld = Pick<WorldGraph, 'byId' | 'shop'>;

/** The shop row of the counter in `room`, or undefined where the room holds none. */
function shopIn(world: CounterWorld | undefined, room: RoomId): WorldShop | undefined {
  const here = world?.byId(room);
  return here?.shop === undefined ? undefined : world?.shop(here.shop);
}

/** The bank here by the realm's shop row, null off a bank, so *not your bank* can be said. */
export function vaultHere(world: CounterWorld | undefined, state: CharacterState): Vault | null {
  const at = roomAddress(state.room);
  const shop = at === null ? undefined : shopIn(world, at);
  return shop?.kind === 'bank' ? { shop: shop.id, name: shop.name } : null;
}

/**
 * The shop in the room that buys a carried item: its shelf lists the item's
 * row (`WorldGraph.stockRooms`, taking). A name several rows share and the
 * room has not settled is bought only where the shelf lists every row.
 */
export function sellCounterHere(world: () => CounterWorld | undefined): SellCounterHere {
  return {
    buying: (room, item) => {
      const shop = shopIn(world(), room);
      if (shop === undefined) return null;
      const candidates = entityCandidates(item);
      if (candidates.length === 0) return null;
      const shelf = new Set(shop.items.map((line) => line.id));
      return candidates.every((id) => shelf.has(id)) ? shop.name : null;
    }
  };
}
