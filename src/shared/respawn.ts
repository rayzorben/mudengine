/**
 * A monster's respawn clock from its last kill (`Monsters.RegenTime`, in hours,
 * counted from the kill: `RegenSlot`): when it is due, how much of the clock
 * has run, and when a warning ahead of it falls. One reading for the Reference
 * card's clock, the map's boss badge and main's boss clock (`BossWatch`), so
 * none of them disagree.
 */
import { HOUR_MS } from './values';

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

/** How long before it is back a warning at `share` of an `hours` clock comes, ms. */
export function warnLeadMs(hours: number, share: number): number {
  return hours * HOUR_MS * (1 - share);
}

/** When `share` of the clock from `killed` has run, ms since the epoch. */
export function warnAt(killed: number, hours: number, share: number): number {
  return killed + hours * HOUR_MS - warnLeadMs(hours, share);
}
