/**
 * Every ganghouse shop in the realm: each house's shop and its shop on Main
 * Road, and Silvermere's `Gang House` counter. The server's `Shops.ShopType`
 * 11 rows (gmud.zip, pmud.zip, stock 1.11p, 2026-11-28) stock nothing in the
 * database, so `indexShops` drops them as placeholders and the world file
 * keeps only each room's shop number. Those rooms are found by the names the
 * realm prints for them, Paradigm's where the stock server prints another
 * (`paradigmName`, format 82): `<Colour> House Shop`, `<Colour> Road Shop`
 * and `Gang House`. 19 rooms in MajorMUD's world, 27 in Paradigm's, each a
 * type 11 shop number in its database.
 */
import { roomId, type RoomId, type WorldRoom } from '../../shared/world';

export interface GangShopWorld {
  everyRoom(): Iterable<WorldRoom>;
}

const GANG_SHOP_NAME = /^(?:\S+ (?:House|Road) Shop|Gang House)$/;

/** Whether the room is a ganghouse shop: a shop room under one of the realm's gang shop names. */
export function isGangShop(room: Pick<WorldRoom, 'name' | 'paradigmName' | 'shop'>): boolean {
  return room.shop !== undefined && GANG_SHOP_NAME.test((room.paradigmName ?? room.name).trim());
}

/** Worked out once per realm loaded, on the first ask: a scan of every room. */
const books = new WeakMap<GangShopWorld, readonly RoomId[]>();

/** The ganghouse shops, in room order; none where the realm has none. */
export function gangShopRooms(world: GangShopWorld): readonly RoomId[] {
  const kept = books.get(world);
  if (kept !== undefined) return kept;
  const rooms: RoomId[] = [];
  for (const room of world.everyRoom()) {
    if (isGangShop(room)) rooms.push(roomId(room.map, room.room));
  }
  books.set(world, rooms);
  return rooms;
}
