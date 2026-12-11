/**
 * The options a realm can have on, as its menu lists them under the realm:
 * `Personal Monster Spawns On`, `Lootboxes On`, `Loot Tracking On` and
 * `Weekly Quests On` (the realm's handoff to client developers, 2026-12-06,
 * section 7; no capture until the test realm opens, 2026-12-20). A realm with
 * an option off sends none of its text and has none of its commands.
 */

/** The four, by the menu's own words. */
export const REALM_OPTIONS = [
  'Personal Monster Spawns',
  'Lootboxes',
  'Loot Tracking',
  'Weekly Quests'
] as const;

export type RealmOption = (typeof REALM_OPTIONS)[number];

/** The option a menu line names, or null for words that are none of the four. */
export function asRealmOption(words: string | undefined): RealmOption | null {
  return REALM_OPTIONS.find((option) => option === words?.trim()) ?? null;
}
