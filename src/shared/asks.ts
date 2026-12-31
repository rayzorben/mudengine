/**
 * What the client asks the realm on its own to keep the cards current, as
 * settings (todo 118): `i`, `st` and `exp` again once their answer is old,
 * `who` while the who list is out of date, `abil` each session and again once
 * it is old, `? exp` for the level held, the spell list, `st` when a
 * buff is ending, `stat a`, and a look at a charged item, again once its
 * count is old. A fact never asked stays unknown on the cards. The options
 * file, the character file and both settings pages read it through
 * `normalizeAsks`. The why is in
 * `mudengine-automation` › *A routine reacts to what happens*.
 */
import { bool, int, isRecord, minutesMs } from './values';

export interface AsksConfig {
  /** Minutes an inventory (`i`) may get before it is asked again. 0 never asks. */
  inventoryMinutes: number;
  /** Minutes a stat sheet (`st`) may get before it is asked again. 0 never asks. */
  statsMinutes: number;
  /** Minutes `exp` may get before it is asked again. 0 never asks. */
  expMinutes: number;
  /** The fewest minutes between two `who` asks while the who list is out of date. 0 never asks. */
  whoMinutes: number;
  /** `abil` once each session: the only place the realm states a quest's rank. */
  abilities: boolean;
  /** Minutes an `abil` answer may get before it is asked again. 0 never asks again. */
  abilitiesMinutes: number;
  /** `? exp` once while the table has no row for the level held, for the level meter. */
  expTable: boolean;
  /** `spells` or `powers` once the prompt says which, and again when the book changes. */
  spellbook: boolean;
  /** `st` when a line may have ended a buff, so the sheet's effects say which. */
  statsOnBuffEnding: boolean;
  /** `stat a` once for each mix of what the character is, wears and has up. */
  statAll: boolean;
  /** `look` at a charged item whose uses are unknown, once a session. */
  itemUses: boolean;
  /**
   * Minutes the count of an item a route uses (a token) may get before it is
   * looked at again. 0 never looks again.
   */
  itemUsesMinutes: number;
  /**
   * `spawns` once a session on a realm whose menu lists personal monster
   * spawns, and again after a boss flags the character or a summon charge moves.
   */
  spawns: boolean;
}

/** Each at what the client did before it was a setting. */
export const DEFAULT_ASKS: AsksConfig = {
  inventoryMinutes: 2,
  statsMinutes: 5,
  expMinutes: 5,
  whoMinutes: 1,
  abilities: true,
  // Twice a day (the user, 2026-11-10).
  abilitiesMinutes: 720,
  expTable: true,
  spellbook: true,
  statsOnBuffEnding: true,
  statAll: true,
  itemUses: true,
  // Every three hours (the user, 2026-12-11).
  itemUsesMinutes: 180,
  spawns: true
};

/** The minute figures' bounds: a day at most. */
export const ASKS_RANGES = {
  inventoryMinutes: [0, 1440],
  statsMinutes: [0, 1440],
  expMinutes: [0, 1440],
  whoMinutes: [0, 1440],
  abilitiesMinutes: [0, 1440],
  itemUsesMinutes: [0, 1440]
} as const satisfies Partial<Record<keyof AsksConfig, readonly [number, number]>>;

/** The block out of whatever the file or the window holds, each key defaulted and bounded. */
export function normalizeAsks(value: unknown): AsksConfig {
  const raw = isRecord(value) ? value : {};
  const d = DEFAULT_ASKS;
  const minutes = (key: keyof typeof ASKS_RANGES): number =>
    int(raw[key], d[key], ...ASKS_RANGES[key]);
  return {
    inventoryMinutes: minutes('inventoryMinutes'),
    statsMinutes: minutes('statsMinutes'),
    expMinutes: minutes('expMinutes'),
    whoMinutes: minutes('whoMinutes'),
    abilities: bool(raw['abilities'], d.abilities),
    abilitiesMinutes: minutes('abilitiesMinutes'),
    expTable: bool(raw['expTable'], d.expTable),
    spellbook: bool(raw['spellbook'], d.spellbook),
    statsOnBuffEnding: bool(raw['statsOnBuffEnding'], d.statsOnBuffEnding),
    statAll: bool(raw['statAll'], d.statAll),
    itemUses: bool(raw['itemUses'], d.itemUses),
    itemUsesMinutes: minutes('itemUsesMinutes'),
    spawns: bool(raw['spawns'], d.spawns)
  };
}

/** A period in minutes as milliseconds; 0, never asking, is never due. */
export function askEveryMs(minutes: number): number {
  return minutes > 0 ? minutesMs(minutes) : Infinity;
}
