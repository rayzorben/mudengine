/**
 * The records kept per realm played on one world, each its own file:
 * `memory/<kind>-<playedKey>.json`, stamped `world@played`, which is what the
 * todo 34 migration writes.
 */
import { playedKey, playedStamp } from './RealmLore';

export type KeptKind = 'finds' | 'shops' | 'descriptions' | 'floor' | 'hunt' | 'gear' | 'bosses';

/** Which realm's record is asked for, and where its file goes. */
export interface PlayedRealm {
  world: string;
  played: string;
  /** The path of a file of this name beside the other records. */
  fileFor(name: string): string;
}

/** The record of one kind for one realm, opened on first use and held in `open`. */
export function keptPerPlayed<T>(
  open: Map<string, T>,
  kind: KeptKind,
  { world, played, fileFor }: PlayedRealm,
  create: (file: string, stamp: string) => T
): T {
  const key = playedKey(world, played);
  const existing = open.get(key);
  if (existing) return existing;
  const store = create(fileFor(`${kind}-${key}.json`), playedStamp(world, played));
  open.set(key, store);
  return store;
}
