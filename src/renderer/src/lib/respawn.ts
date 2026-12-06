/**
 * A monster's respawn clock from its last kill (`Monsters.RegenTime`, in hours,
 * counted from the kill: `RegenSlot`): when it is due, and how much of the
 * clock has run. One reading for the Reference card's clock and the map's
 * boss badge, so the two never disagree.
 */
import { HOUR_MS } from '@shared/values';

export interface Respawn {
  /** When it is due back, ms since the epoch. */
  due: number;
  /** How much of the clock has run, 0 to 1. */
  share: number;
}

/** Null where there is no kill or no clock to count from. */
export function respawnOf(
  killed: number | null,
  hours: number | null,
  now: number
): Respawn | null {
  if (killed === null || hours === null || hours <= 0) return null;
  const due = killed + hours * HOUR_MS;
  return { due, share: Math.min(1, Math.max(0, (now - killed) / (due - killed))) };
}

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
