import { clockText } from '@shared/clockText';
import { hasOwnClock } from '@shared/mobFind';
import type { WorldMob } from '@shared/world';

/** A regen time, which the world database states in whole hours, as a clock. */
export function hoursClockText(hours: number): string {
  return clockText(hours * 3600);
}

/**
 * A monster's own clock, `Monsters.RegenTime` (format 36), as text; null where
 * it has none and comes back with its room. The Room card's lair chip and the
 * monster card's regen band both read it from here; "has a clock of its own" is
 * `hasOwnClock`, shared with the find that walks such a monster's lairs.
 */
export function regenClockText(mob: Pick<WorldMob, 'regenHours'>): string | null {
  return hasOwnClock(mob) ? hoursClockText(mob.regenHours) : null;
}

/**
 * The clock a room's resident comes back on where `regenHours` states none
 * (`WorldMob.residentHours`, format 74), as text; null where it has none. Only
 * the monster card reads it: a lair holding the same row stays on its delay.
 */
export function residentClockText(mob: Pick<WorldMob, 'residentHours'>): string | null {
  return mob.residentHours !== undefined && mob.residentHours > 0
    ? hoursClockText(mob.residentHours)
    : null;
}
