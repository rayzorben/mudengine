/**
 * Standing still for a bar. `stillForEither` is `stillFor` asked of health
 * and of mana, for a caller that does not care which. `keepsMoving` is the
 * room that overrules it: one the realm data marks as on a timer
 * (`Room.keepMoving`, the Great Pyramid's first floor), where no rest is
 * taken and nothing waits for the party's health or mana.
 */
import type { CharacterState } from './character';
import { stillFor, type HealthConfig } from './config';

export function stillForEither(
  vitals: Parameters<typeof stillFor>[1],
  health: HealthConfig,
  held: boolean,
  marginWhenUncapped: number
): boolean {
  return (
    stillFor('health', vitals, health, held, marginWhenUncapped) ||
    stillFor('mana', vitals, health, held, marginWhenUncapped)
  );
}

/** Whether the character stands in a room on a timer. A room the client has not placed is not one. */
export function keepsMoving(state: Pick<CharacterState, 'room'>): boolean {
  return state.room.keepMoving === true;
}
