/**
 * Where a boss stands on the map, read off its respawn clock (`respawnOf`,
 * `src/shared/respawn.ts`, which main's boss clock reads as well).
 */
import type { Respawn } from '@shared/respawn';

/**
 * Where a boss stands by this character's record: `killed` while its clock
 * runs, `due` once the clock has run out since the last kill (it should be up
 * again), `unknown` with no kill on record. Nothing records a boss seen alive.
 */
export const BOSS_STATES = ['due', 'killed', 'unknown'] as const;
export type BossState = (typeof BOSS_STATES)[number];

export function bossState(respawn: Respawn | null, now: number): BossState {
  if (respawn === null) return 'unknown';
  return respawn.due > now ? 'killed' : 'due';
}
