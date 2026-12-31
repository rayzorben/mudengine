/**
 * A boss's lootboxes on the room's floor list, between two displays of the
 * room: one comes with `A lootbox for <Name> materializes on the ground!`, and
 * goes when it is emptied or crumbles. What a box spilled is on the floor and
 * unnamed until the room is shown again. See `src/shared/lootbox.ts`.
 */
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import { lootboxOf } from '../../shared/lootbox';
import { withoutRoomItem, withRoomItem } from './inventory';

export function lootboxMoved(
  s: CharacterState,
  { type, groups }: Pick<Block, 'type' | 'groups'>
): CharacterState | null {
  const owner = groups['player'];
  // `The lootbox for Gandalf remains.` leaves it where it is.
  if (owner === undefined || groups['left'] !== undefined) return null;
  const box = lootboxOf(owner);
  return type === 'lootbox-appears' ? withRoomItem(s, box) : withoutRoomItem(s, box);
}
