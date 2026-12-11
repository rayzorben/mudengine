import type { CharacterState } from '../../shared/character';

/** `You` and this character's own name are the same actor, said to two audiences. */
export function isSelf(who: string | undefined, state: Pick<CharacterState, 'name'>): boolean {
  if (who === undefined) return false;
  if (/^you$/i.test(who)) return true;
  return state.name !== null && who.toLowerCase() === state.name.toLowerCase();
}
