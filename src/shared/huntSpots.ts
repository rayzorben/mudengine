/**
 * What a hunting spot is called wherever one is kept or compared: the
 * Hunting grounds card's rows, the survey's spots (`hunting.ts`) and the
 * rates kept against them (`Belongings.huntRates`) share these keys.
 */

/** A loop's key is told from a lair's, since a loop may be named as a lair is. */
export const loopKey = (name: string): string => `loop:${name}`;
/** A lair place's key, from its id (`HuntLair.g`), which holds no colon. */
export const lairKey = (g: string): string => `lair:${g}`;

/**
 * Whether a kept key is one of the two above. The survey before 2026-11-28
 * keyed a lair `lair:<most>:<rows>:<delay>`, a room's own monster
 * `resident:<id>` and a timed room `seen:<room>`; a lair place's id holds no
 * colon, so an old lair key is told from a new one by its second.
 *
 * Every `loop:` key is kept: before 2026-11-28 the survey made none, and a
 * rate was kept only where the hunt's key was its survey spot's own
 * (`AutoHunt.keepHonest`), so no rate was ever filed under one.
 */
export const isSpotKey = (key: string): boolean =>
  key.startsWith('loop:') || (key.startsWith('lair:') && !key.slice('lair:'.length).includes(':'));

/**
 * Whether a loop's planned lap can be walked now: every room of it, the ones
 * between its lairs included, is a room the character can walk to. The survey
 * lists a loop by this and the card calls it shut by this (`HuntRealm.loopsShut`).
 */
export const lapInReach = (
  lap: readonly string[],
  reach: { has(room: string): boolean }
): boolean => lap.every((room) => reach.has(room));

/** A monster with less of the spawns than this is left out of the worst round and the lists. */
export const REAL_SHARE = 0.02;
