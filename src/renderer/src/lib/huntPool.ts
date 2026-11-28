/**
 * The lairs worth a gear search when the Hunting card is asked for the best
 * gear and lair: the ones that already pay in some gear set first, then the
 * richest of the rest that a look at the open set says are not hopeless. A
 * lair the character cannot walk to is never searched.
 */
import {
  index,
  REFILL_NET_MINUTES,
  SEC_PER_ROUND,
  type HuntData,
  type HuntLair
} from '@shared/huntData';
import { ENGAGE_SECONDS_A_MONSTER } from '@shared/huntModel';
import { walkOf } from '@shared/huntLair';
import type { HuntReach, PricedSet } from './huntRows';
import { tuning } from './tuning';

/** The most exp an hour a lair could pay if every monster died in one round with no rest. */
export function potential(D: HuntData, lair: HuntLair, walkSpeed: number): number {
  const mobs = lair.mobs.flatMap((n) => index(D).mob.get(n) ?? []);
  if (mobs.length === 0) return 0;
  const exp = mobs.reduce((sum, mob) => sum + mob.exp * (mob.xm || 1), 0) / mobs.length;
  let monsters = 0;
  let rooms = 0;
  for (const [most, count] of lair.maxes) {
    monsters += most * count;
    rooms += count;
  }
  if (rooms === 0) return 0;
  const per = monsters / rooms;
  const cycle = per * SEC_PER_ROUND + walkOf(lair) * walkSpeed + ENGAGE_SECONDS_A_MONSTER * per;
  const supply = lair.n * (60 / Math.max(REFILL_NET_MINUTES, lair.delay - REFILL_NET_MINUTES));
  return exp * per * Math.min(3600 / cycle, supply);
}

/** The lairs to search, by id, best prospects first. */
export function searchPool(
  D: HuntData,
  sets: readonly (PricedSet | null)[],
  active: number,
  reach: HuntReach
): string[] {
  const open = sets[active];
  if (open === null || open === undefined) return [];
  const within = D.lairs.filter((lair) => reach.of(lair) !== 'shut');
  const paying = new Map<string, number>();
  for (const set of sets) {
    if (set === null) continue;
    for (const lair of within) {
      const exp = set.lairs.get(lair.g)?.expPerHour ?? 0;
      if (exp > (paying.get(lair.g) ?? 0)) paying.set(lair.g, exp);
    }
  }
  const pool = [...paying.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, tuning().huntPoolPayingFirst)
    .map(([g]) => g);
  const rich = within
    .map((lair) => ({ lair, value: potential(D, lair, open.sheet.walkSpeed) }))
    .sort((a, b) => b.value - a.value);
  for (const { lair } of rich) {
    if (pool.length >= tuning().huntPoolSize) break;
    if (pool.includes(lair.g)) continue;
    const now = open.lairs.get(lair.g);
    if (now === undefined || now.reason === 'immune') continue;
    if (!(now.rtk > 0) || now.rtk > tuning().huntPoolMostRounds) continue;
    if (now.avgDmg * now.rtk * now.numMobs < open.sheet.hp * tuning().huntPoolMostHitsARoom)
      pool.push(lair.g);
  }
  return pool;
}
