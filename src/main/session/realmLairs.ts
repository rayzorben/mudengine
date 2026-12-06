/**
 * A realm's lairs, once per spawn list (`lairKey`): two rooms that spawn the
 * same monsters at the same cap hold the same fight, so the odds book owes one
 * fight for both. The list is the same for every character on the realm, so
 * the rooms are walked once per world. Walking Paradigm's 57,511 rooms for
 * each new book was a second of the first minute after a restart with seven
 * characters (2026-12-06).
 */
import type { WorldGraph } from '../world/WorldGraph';
import { lairKey, type WorldRoom } from '../../shared/world';

/** A spawn list and the first room in the realm's order that holds it. */
export interface RealmLair {
  readonly key: string;
  readonly room: WorldRoom;
}

/** Kept by the world itself: a realm loaded again is a new world, walked again. */
const KEPT = new WeakMap<object, readonly RealmLair[]>();

export function realmLairs(world: Pick<WorldGraph, 'everyRoom'>): readonly RealmLair[] {
  const kept = KEPT.get(world);
  if (kept !== undefined) return kept;
  const lairs: RealmLair[] = [];
  const seen = new Set<string>();
  for (const room of world.everyRoom()) {
    if (room.lair === undefined) continue;
    const key = lairKey(room.lair);
    if (seen.has(key)) continue;
    seen.add(key);
    lairs.push({ key, room });
  }
  KEPT.set(world, lairs);
  return lairs;
}
