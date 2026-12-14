/**
 * Which of a living portrait's clips a line plays (todo 20261212-0111-01): the character's own
 * swing plays the attack clip, its own cast the cast clip. A swing is `You <verb> <target> for N
 * damage!` (`user-hits` with `You` as attacker) or a miss (`user-misses`). A cast is any of its
 * own results (`isCastResult`): the confirmation, the resist, the fizzle, the immunity, or the
 * blow a spell lands, whose line reads `cast …`. Monsters' and other players' lines play nothing.
 */
import type { Block } from './blocks';
import type { ActionClip } from './portrait';
import { isCastResult } from './spellcraft';

export function ownActionOf(block: Pick<Block, 'type' | 'groups'>): ActionClip | null {
  if (isCastResult(block)) return 'cast';
  if (block.type === 'user-misses') return 'attack';
  return block.type === 'user-hits' && block.groups['attacker'] === 'You' ? 'attack' : null;
}
