/**
 * Where a person hands over an item no shop sells, as `StopperOutfit`'s
 * counter: the gnome alchemist's potion of levitation, 100 gold crowns a copy
 * (Rayzor, OCI, 2026-12-27 19:56). A summons is a fight and a handover that
 * takes an item is a quest's, so neither is a counter for a party.
 */
import { asRoomReference, type ItemAsk, type WorldItem } from '../../shared/world';
import type { StopperCounter } from './RoomHazards';

export interface AskedCounterParts {
  item(id: number): Pick<WorldItem, 'id' | 'name' | 'from'> | undefined;
  /** The rooms where saying something gets it, nearest first (`ItemSources.asks`). */
  asks(item: { id: number; name: string }): readonly ItemAsk[];
}

export function askedCounter(
  items: readonly number[],
  parts: AskedCounterParts
): StopperCounter | null {
  for (const id of items) {
    const item = parts.item(id);
    if (item === undefined) continue;
    for (const ask of parts.asks({ id, name: item.name })) {
      const given = item.from?.find((from) => from.kind !== 'killed' && from.room === ask.room);
      const at = asRoomReference(ask.room);
      if (at === null || ask.summons !== undefined || given === undefined) continue;
      if (given.takes !== undefined) continue;
      return {
        room: ask.room,
        at,
        shop: ask.roomName,
        item: { id, name: item.name },
        asked: { say: ask.say, price: given.price ?? 0 }
      };
    }
  }
  return null;
}
