/**
 * What a death left on the floor, item by item (the user, 2026-12-01).
 *
 * On MajorMUD a death drops the inventory and the purse in the room the
 * character stood in, and a full room spills what does not fit into the rooms
 * beside it. The list is written at the death from the inventory as it stood,
 * with how many of each, and an entry is crossed off as `You took` or `You
 * picked up` brings it back in the pile's room or one in its reach. Once the
 * pick-up at the pile is over, what is still on the list is missing, and the
 * list is forgotten `deathPile.forgetHours` after that. One list a death, kept
 * in the character's record (`Belongings`). A death in a room the client
 * could not place keeps none: there is no room to come back to. Pure and
 * dependency-free like all of `shared/`.
 */
import type { Coins, Denomination } from './character';
import { STOCK_COIN, stockPlural } from './coins';
import { countedEntries, sameItem } from './items';
import { roomId, type RoomId } from './world';

/** One entry: how many the character died with and how many are still out. */
export interface PileItem {
  /** The item's name, or for coins the stock name of several (`gold crowns`). */
  name: string;
  count: number;
  left: number;
  /** Present on a purse entry: which coin. */
  coin?: Denomination;
}

export interface DeathPile {
  /** The room died in. */
  map: number;
  room: number;
  name: string | null;
  /** When the character died: the list's identity. */
  at: number;
  items: readonly PileItem[];
  /** Whether an inventory listing since the death has taken off what the death left carried. */
  settled: boolean;
  /** When the pick-up at the pile was over, or null before one: the forgetting counts from here. */
  acquiredAt: number | null;
  /** The rooms a full floor can have spilled into, or null until swept: then the room alone. */
  reach: readonly RoomId[] | null;
}

export type DeathPiles = readonly DeathPile[];

/** The room as the state placed it. */
interface Placed {
  map: number | null;
  number: number | null;
  name: string | null;
}

/** What the character carried, as the inventory holds it. */
export interface Carried {
  /** One name a copy, keys included. */
  names: readonly string[];
  coins: Coins;
}

/** An item, or a coin by its denomination. */
export type Thing = Pick<PileItem, 'name' | 'coin'>;

/** Whether two entries are the same thing: a coin by its denomination, an item by its name. */
export function sameThing(a: Thing, b: Thing): boolean {
  return a.coin === undefined && b.coin === undefined
    ? sameItem(a.name, b.name)
    : a.coin === b.coin;
}

/** The room a list's pile lies in. */
export function pileRoom(pile: DeathPile): RoomId {
  return roomId(pile.map, pile.room);
}

/** Whether `here` is the pile's room or one a full floor can have spilled into. */
export function pileReaches(pile: DeathPile, here: RoomId | null): boolean {
  return here !== null && (here === pileRoom(pile) || pile.reach?.includes(here) === true);
}

function coinEntries(coins: Coins): PileItem[] {
  return (Object.keys(STOCK_COIN) as Denomination[]).flatMap((coin) => {
    const count = coins[coin] ?? 0;
    return count > 0 ? [{ name: stockPlural(coin), count, left: count, coin }] : [];
  });
}

/**
 * A death in `room` holding `carried`: its list added. The same lists where
 * nothing was carried (a second death on the way back from the temple leaves
 * no pile and must not hide the first) and where the room is not placed.
 */
export function withDeath(
  piles: DeathPiles,
  room: Placed,
  carried: Carried,
  at: number
): DeathPiles {
  if (room.map === null || room.number === null) return piles;
  const items = [
    ...countedEntries(carried.names).map((row) => ({ ...row, left: row.count })),
    ...coinEntries(carried.coins)
  ];
  if (items.length === 0) return piles;
  const pile: DeathPile = {
    map: room.map,
    room: room.number,
    name: room.name,
    at,
    items,
    settled: false,
    acquiredAt: null,
    reach: null
  };
  return [...piles, pile];
}

/** What a list still has out, in its own order. */
export function owed(pile: DeathPile): PileItem[] {
  return pile.items.filter((item) => item.left > 0);
}

/** The lists with `changed` in place of the one of its death, or without it once nothing is out. */
function replaced(piles: DeathPiles, changed: DeathPile): DeathPiles {
  return owed(changed).length === 0
    ? withoutPile(piles, changed.at)
    : piles.map((pile) => (pile.at === changed.at ? changed : pile));
}

/**
 * The first inventory listing after a death: what it still lists never
 * dropped, so it comes off each list not yet settled. `left` falls to what
 * the listing cannot account for and never rises, so a copy picked up before
 * the listing is not counted twice.
 */
export function withPackListed(piles: DeathPiles, carried: Carried, listedAt: number): DeathPiles {
  let next = piles;
  for (const pile of piles) {
    if (pile.settled || pile.at >= listedAt) continue;
    const items = pile.items.map((item) => {
      const held =
        item.coin === undefined
          ? carried.names.filter((name) => sameItem(name, item.name)).length
          : (carried.coins[item.coin] ?? 0);
      const left = Math.max(0, Math.min(item.left, item.count - held));
      return left === item.left ? item : { ...item, left };
    });
    next = replaced(next, { ...pile, items, settled: true });
  }
  return next;
}

/**
 * A pick-up in `here`: the count off the first list in whose reach the room
 * is and which is owed `thing`. The same lists where none
 * is: the same item taken anywhere else is another one.
 */
function withTaken(
  piles: DeathPiles,
  here: RoomId | null,
  thing: Thing,
  count: number,
  /** The one death's list, where it is known. */
  death: number | null = null
): DeathPiles {
  if (count <= 0) return piles;
  const open = (item: PileItem): boolean => item.left > 0 && sameThing(item, thing);
  const from = piles.find(
    (pile) =>
      (death === null || pile.at === death) && pileReaches(pile, here) && pile.items.some(open)
  );
  if (from === undefined) return piles;
  const first = from.items.find(open);
  const items = from.items.map((held) =>
    held === first ? { ...held, left: Math.max(0, held.left - count) } : held
  );
  return replaced(piles, { ...from, items });
}

/** `You took <item>` in `here`. */
export function withPileTaken(
  piles: DeathPiles,
  here: RoomId | null,
  item: string,
  count: number
): DeathPiles {
  return withTaken(piles, here, { name: item }, count);
}

/** `You picked up <count> <coin>` in `here`. */
export function withPileCoins(
  piles: DeathPiles,
  here: RoomId | null,
  coin: Denomination,
  count: number
): DeathPiles {
  return withTaken(piles, here, { name: stockPlural(coin), coin }, count);
}

/**
 * `count` of `thing` given back by another player, wherever
 * the character stands: off the newest list owed it. A gift is a pick-up at
 * the pile by somebody else, so the forgetting counts from the first (Rayzor,
 * 2026-12-31: Soul gave back seventeen items and the list still held them all).
 */
export function withPileGiven(
  piles: DeathPiles,
  thing: Thing,
  count: number,
  at: number
): DeathPiles {
  const pile = piles.findLast((each) =>
    each.items.some((held) => held.left > 0 && sameThing(held, thing))
  );
  if (pile === undefined) return piles;
  return withAcquired(withTaken(piles, pileRoom(pile), thing, count, pile.at), pile.at, at);
}

/** One list changed by `change`, the same lists where it is gone or the change is none. */
function amended(
  piles: DeathPiles,
  death: number,
  change: (pile: DeathPile) => DeathPile
): DeathPiles {
  const pile = piles.find((held) => held.at === death);
  const next = pile === undefined ? undefined : change(pile);
  return next === pile ? piles : piles.map((held) => (held === pile && next ? next : held));
}

/** The pick-up at the pile of the death at `death` was over at `when`: stamped once. */
export function withAcquired(piles: DeathPiles, death: number, when: number): DeathPiles {
  return amended(piles, death, (pile) =>
    pile.acquiredAt === null ? { ...pile, acquiredAt: when } : pile
  );
}

/** The rooms the pile of the death at `death` can have spilled into, swept once. */
export function withReach(piles: DeathPiles, death: number, reach: readonly RoomId[]): DeathPiles {
  return amended(piles, death, (pile) => (pile.reach === null ? { ...pile, reach } : pile));
}

/** Whether a list's pick-up was over at least `forgetMs` before `now`. */
export function forgettable(pile: DeathPile, now: number, forgetMs: number): boolean {
  return pile.acquiredAt !== null && now - pile.acquiredAt >= forgetMs;
}

/** The lists without the one of the death at `death`. */
export function withoutPile(piles: DeathPiles, death: number): DeathPiles {
  return piles.some((pile) => pile.at === death)
    ? piles.filter((pile) => pile.at !== death)
    : piles;
}

/** One list without its entry `name`, picked up or not; gone once nothing else is out. */
export function withoutPileItem(piles: DeathPiles, death: number, name: string): DeathPiles {
  const pile = piles.find((held) => held.at === death);
  if (pile === undefined || !pile.items.some((item) => item.name === name)) return piles;
  return replaced(piles, { ...pile, items: pile.items.filter((item) => item.name !== name) });
}

/** The lists with what was taken off `pile` back on it: its entries, or the list where it is gone. */
export function returnedPile(piles: DeathPiles, pile: DeathPile): DeathPiles {
  const held = piles.find((each) => each.at === pile.at);
  if (held === undefined) return [...piles, pile].sort((a, b) => a.at - b.at);
  const missing = pile.items.filter(({ name }) => !held.items.some((item) => item.name === name));
  return amended(piles, pile.at, (now) => ({ ...now, items: [...now.items, ...missing] }));
}

/** Parsed, not trusted: the record is a file on disk anything may have edited. */
export function isDeathPile(value: unknown): value is DeathPile {
  if (typeof value !== 'object' || value === null) return false;
  const pile = value as Partial<DeathPile>;
  const time = (figure: unknown): boolean => typeof figure === 'number' && Number.isFinite(figure);
  return (
    Number.isInteger(pile.map) &&
    Number.isInteger(pile.room) &&
    (pile.name === null || typeof pile.name === 'string') &&
    time(pile.at) &&
    typeof pile.settled === 'boolean' &&
    (pile.acquiredAt === null || time(pile.acquiredAt)) &&
    (pile.reach === null ||
      (Array.isArray(pile.reach) && pile.reach.every((room) => typeof room === 'string'))) &&
    Array.isArray(pile.items) &&
    pile.items.every(isPileItem)
  );
}

function isPileItem(value: unknown): value is PileItem {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Partial<PileItem>;
  const { count, left, coin } = item;
  return (
    typeof item.name === 'string' &&
    item.name.length > 0 &&
    (coin === undefined || Object.hasOwn(STOCK_COIN, coin)) &&
    typeof count === 'number' &&
    Number.isInteger(count) &&
    count > 0 &&
    typeof left === 'number' &&
    Number.isInteger(left) &&
    left >= 0 &&
    left <= count
  );
}
