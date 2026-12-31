/**
 * What a death pile's entry is on the floor and in a `get`: shared by the
 * character's own pick-up (`DeathPile`) and `get deathpile`, which takes
 * another character's (`session/RecoveredLoot`).
 */
import type { CharacterState, Denomination } from '../../shared/character';
import type { PileItem } from '../../shared/deathPile';
import { lyingCount } from '../../shared/lying';
import { countedAsks, type RealmFamily } from '../../shared/realm';

export interface PileWords {
  /** The server's family, for whether it reads a count in front of an item's name. */
  family(): RealmFamily | null;
  /** The word that picks a coin up on this realm. */
  coinWord(coin: Denomination): string;
}

/** How many of an entry the floor here lists, in the open or turned up by a search. */
export function onFloor(
  { room }: Pick<CharacterState, 'room'>,
  item: Pick<PileItem, 'name' | 'coin'>
): number {
  if (item.coin !== undefined) return room.cash?.[item.coin] ?? 0;
  return lyingCount(room, item.name);
}

/**
 * What follows `get` for `count` of an entry. A coin's bare word takes the
 * whole pile (`AutoLoot`), so the count goes in front only where the floor
 * holds more than is wanted: `Syntax: GET 5 {Currency}`.
 */
export function pileGets(
  item: Pick<PileItem, 'name' | 'coin'>,
  count: number,
  floor: number,
  words: PileWords
): string[] {
  if (item.coin === undefined) return countedAsks(item.name, count, words.family());
  const word = words.coinWord(item.coin);
  return [floor > count ? `${count} ${word}` : word];
}
