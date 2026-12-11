/**
 * Whether a character stands still for either vital: `stillFor` asked of
 * health and of mana, for a caller that does not care which.
 */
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
