/** Who a side tab is, as far as the game has said: one reading for own, shared and away tabs. */
import type { CharacterState } from '@shared/character';
import { levelWaiting } from '@shared/characterNotices';

export interface SideTabCharacter {
  readonly name: string;
  readonly level: number | null;
  /** The level its experience pays for past the one held (`levelWaiting`). */
  readonly waiting: number | null;
  readonly race: string | null;
  readonly className: string | null;
}

export function sideCharacter(
  name: string,
  character: Pick<CharacterState, 'progress' | 'race' | 'className'> | undefined
): SideTabCharacter {
  return {
    name,
    level: character?.progress.level ?? null,
    waiting: character === undefined ? null : levelWaiting(character.progress),
    race: character?.race ?? null,
    className: character?.className ?? null
  };
}
