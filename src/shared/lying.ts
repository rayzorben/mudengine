/**
 * What lies in a room a name each: the copies the room lists in the open and
 * the copies a search turned up (`Room.hidden`). A `get` takes the open copies
 * of a name first (`withoutRoomItem`), so the open floor is read first.
 */
import type { Room } from './character';
import type { ItemEntity } from './entities';
import { sameItem } from './items';

/** One name lying in a room. */
export interface Lying {
  /** The first entity of the name read, the open floor's where it lists one. */
  pile: ItemEntity;
  /** Copies in the open. */
  open: number;
  /** Copies a search turned up. */
  found: number;
}

type Floors = Pick<Room, 'items' | 'hidden'>;

/** The room's two floors, a name each. */
export function lyingIn(room: Floors): Lying[] {
  const lying: Lying[] = [];
  const add = (pile: ItemEntity, hidden: boolean): void => {
    const count = pile.count ?? 1;
    let entry = lying.find((each) => sameItem(each.pile.name, pile.name));
    if (entry === undefined) {
      entry = { pile, open: 0, found: 0 };
      lying.push(entry);
    }
    if (hidden) entry.found += count;
    else entry.open += count;
  };
  for (const pile of room.items) add(pile, false);
  for (const pile of room.hidden) add(pile, true);
  return lying;
}

/** How many of `name` the room's floors list, in the open or turned up by a search. */
export function lyingCount(room: Floors, name: string): number {
  return lyingIn(room)
    .filter((each) => sameItem(each.pile.name, name))
    .reduce((sum, each) => sum + each.open + each.found, 0);
}
