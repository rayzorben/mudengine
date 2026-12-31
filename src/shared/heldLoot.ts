/**
 * What a character picked up of other players' and has not given back: a list
 * a player, from their corpse (`recover`) or their death pile (`get
 * deathpile`). Each entry says how many they had, how many were picked up and
 * how many are still carried, so one list covers a pile spilled over several
 * rooms and says what was never found. A pile nobody's saved list names is
 * filed under no player. A list goes once nothing of it is carried. Kept in
 * the character's record (`Belongings`). Pure like all of `shared/`.
 */
import type { Denomination } from './character';
import { STOCK_COIN } from './coins';
import { sameThing, type Thing } from './deathPile';
import { playerKey } from './players';

export interface HeldEntry {
  /** The item's name, or for coins the stock name of several (`gold crowns`). */
  name: string;
  /** Present on a coin entry: which coin. */
  coin?: Denomination;
  /** How many the player had, as far as is known: never under `got`. */
  had: number;
  got: number;
  /** Of `got`, how many are still carried for them. */
  held: number;
  /** Of `got`, how many were given: the rest is held, or was kept, dropped or lost. */
  given: number;
}

export interface HeldLoot {
  /** Whose it is, or null where no saved list says. */
  player: string | null;
  /** When the first of it was picked up. */
  at: number;
  /** The piles whose entries are in `items` already (`HeldSource.key`). */
  piles: readonly string[];
  items: readonly HeldEntry[];
}

export type HeldLoots = readonly HeldLoot[];

/** An item or a coin and how many of it. */
export interface Counted {
  name: string;
  coin?: Denomination;
  count: number;
}

/** What a pick-up came off: one death's list or one room's floor, and what was on it before. */
export interface HeldSource {
  key: string;
  had: readonly Counted[];
}

/** What tells one player's list from another's: null is the pile nobody's list names. */
function sameFile(a: string | null, b: string | null): boolean {
  return a === null || b === null ? a === b : playerKey(a) === playerKey(b);
}

/** The list kept for `player`. */
export function heldFor(all: HeldLoots, player: string | null): HeldLoot | undefined {
  return all.find((loot) => sameFile(loot.player, player));
}

/** How many of `thing` are carried for `player`. */
export function heldCount(all: HeldLoots, player: string | null, thing: Thing): number {
  return heldFor(all, player)?.items.find((entry) => sameThing(entry, thing))?.held ?? 0;
}

/** The entry for `thing` changed, or added from nothing. */
function changed(
  items: readonly HeldEntry[],
  { name, coin }: Counted,
  change: (entry: HeldEntry) => HeldEntry
): HeldEntry[] {
  const thing = { name, ...(coin === undefined ? {} : { coin }) };
  const at = items.findIndex((entry) => sameThing(entry, thing));
  return at < 0
    ? [...items, change({ ...thing, had: 0, got: 0, held: 0, given: 0 })]
    : items.map((entry, index) => (index === at ? change(entry) : entry));
}

/**
 * `things` picked up for `player` at `at`, off `source` where a death's list
 * is known. `lost` is how many of a thing the list holds and the pack no
 * longer does: one dropped and taken again is the same one.
 */
export function withHeld(
  all: HeldLoots,
  player: string | null,
  things: readonly Counted[],
  at: number,
  source: HeldSource | null = null,
  lost: (thing: Thing) => number = () => 0
): HeldLoots {
  const before = heldFor(all, player);
  const loot = before ?? { player, at, piles: [], items: [] };
  let { piles, items } = loot;
  if (source !== null && !piles.includes(source.key)) {
    piles = [...piles, source.key];
    for (const thing of source.had)
      items = changed(items, thing, (entry) => ({ ...entry, had: entry.had + thing.count }));
  }
  for (const thing of things)
    items = changed(items, thing, (entry) => {
      const kept = entry.held - Math.min(entry.held, lost(thing));
      // Picked up before and neither carried nor given: a retake is one of these first.
      const dropped = entry.got - entry.given - kept;
      const got = entry.got + Math.max(0, thing.count - dropped);
      const held = kept + thing.count;
      return { ...entry, got, held, had: Math.max(entry.had, got) };
    });
  const next = { ...loot, piles, items };
  return before === undefined ? [...all, next] : all.map((each) => (each === before ? next : each));
}

/** `things` no longer carried for `player`, given to somebody or not; the list goes once nothing on it is. */
export function withoutHeld(
  all: HeldLoots,
  player: string | null,
  things: readonly Counted[],
  given: boolean
): HeldLoots {
  const loot = heldFor(all, player);
  if (loot === undefined) return all;
  const items = loot.items.map((entry) => {
    const gone = things.find((thing) => sameThing(entry, thing));
    if (gone === undefined) return entry;
    const count = Math.min(entry.held, gone.count);
    const back = given ? count : 0;
    return { ...entry, held: entry.held - count, given: entry.given + back };
  });
  return items.some((entry) => entry.held > 0)
    ? all.map((each) => (each === loot ? { ...loot, items } : each))
    : all.filter((each) => each !== loot);
}

/** How many items the player had and how many were picked up; the coins are left out. */
export function itemFigures(loot: HeldLoot): { got: number; had: number } {
  const items = loot.items.filter((entry) => entry.coin === undefined);
  return {
    got: items.reduce((sum, entry) => sum + entry.got, 0),
    had: items.reduce((sum, entry) => sum + entry.had, 0)
  };
}

/** What the player had that was never picked up, counted. */
export function neverFound(loot: HeldLoot): Counted[] {
  return loot.items
    .filter((entry) => entry.had > entry.got)
    .map(({ name, had, got }) => ({ name, count: had - got }));
}

/** Parsed, not trusted: the record is a file on disk anything may have edited. */
export function isHeldLoot(value: unknown): value is HeldLoot {
  if (typeof value !== 'object' || value === null) return false;
  const loot = value as Partial<HeldLoot>;
  return (
    (loot.player === null || (typeof loot.player === 'string' && loot.player.length > 0)) &&
    Number.isFinite(loot.at) &&
    Array.isArray(loot.piles) &&
    loot.piles.every((key) => typeof key === 'string') &&
    Array.isArray(loot.items) &&
    loot.items.every(isHeldEntry)
  );
}

function isHeldEntry(value: unknown): value is HeldEntry {
  if (typeof value !== 'object' || value === null) return false;
  const { name, coin, had, got, held, given } = value as Partial<HeldEntry>;
  const count = (figure: unknown): figure is number =>
    Number.isInteger(figure) && Number(figure) >= 0;
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    (coin === undefined || Object.hasOwn(STOCK_COIN, coin)) &&
    count(had) &&
    count(got) &&
    count(held) &&
    count(given) &&
    held + given <= got &&
    got <= had
  );
}
