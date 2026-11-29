/**
 * What a character's sheet states, and the hunting simulator's character
 * worked back from it. The game prints totals with the gear on, so the gear's
 * share is taken back off: the sheet is built from what is known so far and
 * the difference from the server's figure is kept as a base stat or an `adj`.
 * The steps and their order are the planner page's `parsePaste`; a paste
 * (`huntPaste.ts`) and the live session (`session/huntSelf.ts`) both feed it.
 */
import {
  readHuntCharacter,
  SLOTS,
  slotAccepts,
  type HuntAdjKey,
  type HuntCharacter,
  type HuntGear,
  type HuntSlotId,
  type HuntStats,
  type HuntTriple
} from './huntCharacter';
import type { HuntData, HuntItem } from './huntData';
import { buildSheet, type HuntSheet } from './huntSheet';
import { calculateAttack, type HuntAttackType } from './huntSwing';

/** One line of an inventory listing. */
export interface HuntHeldItem {
  readonly name: string;
  readonly count: number;
  readonly worn: boolean;
}

/** One attack's row on `st a`: the accuracy and the blow's range. */
export interface HuntStatedRow {
  readonly accuracy: number;
  readonly min: number;
  readonly max: number;
}

/** The `Attack` row, with the two numbers `st a` prints as `QnD(Total)`. */
export interface HuntStatedAttack extends HuntStatedRow {
  /** Quick and deadly's share; null where the source keeps only the total. */
  readonly quick: number | null;
  readonly crits: number;
}

export const HUNT_MARTIAL = ['punch', 'kick', 'jumpkick'] as const;
export type HuntMartialAttack = (typeof HUNT_MARTIAL)[number];

/** What a sheet states. Null is a figure the source did not give, never 0. */
export interface HuntSheetFacts {
  readonly name: string | null;
  readonly level: number | null;
  readonly className: string | null;
  readonly raceName: string | null;
  /** The six stats as shown, gear and spells included. */
  readonly stats: Readonly<Record<keyof HuntStats, number | null>>;
  readonly maxHits: number | null;
  readonly maxMana: number | null;
  /** `Armour Class: a/b` as shown. */
  readonly ac: number | null;
  readonly dr: number | null;
  readonly magicRes: number | null;
  readonly spellcasting: number | null;
  readonly encumbrance: number | null;
  readonly encumbranceMax: number | null;
  /** `Prev:`, protection from evil. */
  readonly prev: number | null;
  readonly dodge: number | null;
  /**
   * `MA Regen: a/b`'s `b`, the passive tick (`MARegen`, the gear's bonus in
   * it). `a` is the meditating tick, `GetBaseMARegen`, which the simulator
   * works out itself (`medRate`).
   */
  readonly manaRegen: number | null;
  readonly attack: HuntStatedAttack | null;
  /** Whether `st a` printed a Smash row; null where no `st a` was read. */
  readonly smashRow: boolean | null;
  /** Whether `st a` printed a Backstab row; null where no `st a` was read. */
  readonly backstabRow: boolean | null;
  /** Punch, kick and jumpkick rows, in that order. */
  readonly martial: readonly [HuntStatedRow | null, HuntStatedRow | null, HuntStatedRow | null];
  /** Everything held, worn or in the pack; null where no listing was read. */
  readonly items: readonly HuntHeldItem[] | null;
}

/** What was read off the facts, with its figures. The words are the dictionary's. */
export type HuntFound =
  | { readonly kind: 'level'; readonly level: number }
  | { readonly kind: 'class'; readonly cls: number }
  | { readonly kind: 'race'; readonly race: number }
  | { readonly kind: 'worn'; readonly count: number }
  | { readonly kind: 'stats' }
  | { readonly kind: 'weight'; readonly current: number; readonly max: number }
  | { readonly kind: 'hits'; readonly max: number }
  | { readonly kind: 'armour'; readonly ac: number; readonly dr: number }
  | { readonly kind: 'magicRes'; readonly value: number }
  | { readonly kind: 'mana'; readonly max: number }
  | { readonly kind: 'spellcasting'; readonly value: number }
  | ({ readonly kind: 'attack'; readonly crits: number } & HuntStatedRow)
  | { readonly kind: 'smash' }
  | ({ readonly kind: 'martial'; readonly attack: HuntMartialAttack } & HuntStatedRow)
  | { readonly kind: 'prev'; readonly value: number };

export interface HuntDerived {
  readonly char: HuntCharacter;
  readonly gear: HuntGear;
  readonly found: readonly HuntFound[];
  /** Worn item names the data does not hold. */
  readonly missing: readonly string[];
}

const STAT_KEYS = ['str', 'agi', 'int', 'wil', 'hea', 'chm'] as const;
/** Every adjustment at 0, as a blank form reads. */
const NO_ADJ = readHuntCharacter(null).adj;
/** Hits no sheet reaches, so the hits the gear and stats add show as what is over it. */
const HITS_PROBE = 100000;
/** How far either way a martial row's range is tried against the server's. */
const MARTIAL_FIT_SPAN = 80;

type Step = { readonly char: HuntCharacter; readonly found: readonly HuntFound[] };

const adjusted = (
  char: HuntCharacter,
  patch: Partial<Record<HuntAdjKey, number>>
): HuntCharacter => ({ ...char, adj: { ...char.adj, ...patch } });

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function identity(D: HuntData, start: HuntCharacter, facts: HuntSheetFacts): Step {
  const found: HuntFound[] = [];
  let char = start;
  if (facts.level) {
    char = { ...char, level: facts.level };
    found.push({ kind: 'level', level: facts.level });
  }
  const className = facts.className;
  const cls = className === null ? undefined : D.classes.find((k) => sameName(k.name, className));
  if (cls) {
    char = { ...char, cls: cls.n };
    found.push({ kind: 'class', cls: cls.n });
  }
  const raceName = facts.raceName;
  const race = raceName === null ? undefined : D.races.find((k) => sameName(k.name, raceName));
  if (race) {
    char = { ...char, race: race.n };
    found.push({ kind: 'race', race: race.n });
  }
  return { char, found };
}

interface Held {
  readonly gear: HuntGear;
  readonly owned: NonNullable<HuntCharacter['owned']>;
  readonly missing: readonly string[];
}

/** Each worn item goes in the first empty slot that takes it, in listing order. */
function heldItems(D: HuntData, items: readonly HuntHeldItem[]): Held {
  const gear: Partial<Record<HuntSlotId, number>> = {};
  const owned = new Map<number, number>();
  const missing: string[] = [];
  for (const entry of items) {
    const item: HuntItem | undefined = D.items.find((i) => sameName(i.name, entry.name));
    if (!item) {
      if (entry.worn) missing.push(entry.name);
      continue;
    }
    // What is owned is weighed whether worn or in the pack, so a swap to a carried piece keeps the load.
    owned.set(item.n, (owned.get(item.n) ?? 0) + entry.count);
    if (!entry.worn) continue;
    const free = SLOTS.find((slot) => slotAccepts(slot, item) && !gear[slot.id]);
    if (free) gear[free.id] = item.n;
  }
  // In item-number order, as the planner's saved characters hold them.
  return { gear, owned: [...owned].sort(([a], [b]) => a - b), missing };
}

function baseStats(D: HuntData, char: HuntCharacter, gear: HuntGear, facts: HuntSheetFacts): Step {
  if (STAT_KEYS.every((k) => facts.stats[k] === null)) return { char, found: [] };
  // A stat nobody has given yet (a blank character's) is nothing under the gear: the gear's part is
  // what the sheet adds to it, and an unknown figure taken off itself would leave no stat at all.
  const under = { ...char.base };
  for (const k of STAT_KEYS) if (!Number.isFinite(under[k])) under[k] = 0;
  const sheet = buildSheet(D, { ...char, base: under }, gear);
  const base = { ...char.base };
  for (const k of STAT_KEYS) {
    const shown = facts.stats[k];
    if (shown !== null) base[k] = shown - (sheet.stats[k] - under[k]);
  }
  return { char: { ...char, base }, found: [{ kind: 'stats' }] };
}

/** Load, hits, armour, magic resistance, mana and spellcasting off `stat` and the inventory's last line. */
function sheetFigures(
  D: HuntData,
  start: HuntCharacter,
  gear: HuntGear,
  facts: HuntSheetFacts
): Step {
  const { ac, dr, magicRes, maxHits, maxMana, spellcasting } = facts;
  const load =
    facts.encumbrance !== null && facts.encumbranceMax !== null
      ? { current: facts.encumbrance, max: facts.encumbranceMax }
      : null;
  const armour = ac !== null && dr !== null ? { ac, dr } : null;
  if (!armour && magicRes === null && maxHits === null && !load) return { char: start, found: [] };
  const found: HuntFound[] = [];
  let char = start;
  if (load) char = { ...char, carried: 0 };
  if (maxHits !== null) char = { ...char, hp: HITS_PROBE };
  let sheet = buildSheet(D, char, gear);
  if (load) {
    char = adjusted(
      { ...char, carried: Math.max(0, load.current - sheet.encCur) },
      { encMax: load.max - sheet.encMax }
    );
    found.push({ kind: 'weight', ...load });
  }
  if (maxHits !== null) {
    char = { ...char, hp: maxHits - (sheet.hp - HITS_PROBE) };
    found.push({ kind: 'hits', max: maxHits });
  }
  sheet = buildSheet(D, char, gear);
  if (armour) {
    char = adjusted(char, { ac: armour.ac - sheet.ac, dr: armour.dr - sheet.dr });
    found.push({ kind: 'armour', ...armour });
  }
  if (magicRes !== null) {
    char = adjusted(char, { mr: magicRes - sheet.mr });
    found.push({ kind: 'magicRes', value: magicRes });
  }
  if (maxMana !== null && sheet.mag) {
    char = adjusted(char, { maxMana: maxMana - sheet.maxMana });
    found.push({ kind: 'mana', max: maxMana });
  }
  if (spellcasting !== null && sheet.mag) {
    char = adjusted(char, { sc: spellcasting - sheet.sc });
    found.push({ kind: 'spellcasting', value: spellcasting });
  }
  return { char, found };
}

const setAt = (triple: HuntTriple, i: number, value: number): HuntTriple => [
  i === 0 ? value : triple[0],
  i === 1 ? value : triple[1],
  i === 2 ? value : triple[2]
];

/** Punch, kick and jumpkick as the server prints them, against no armour. */
function martialRows(
  D: HuntData,
  start: HuntCharacter,
  gear: HuntGear,
  rows: HuntSheetFacts['martial']
): Step {
  const found: HuntFound[] = [];
  const none: HuntTriple = [0, 0, 0];
  let char: HuntCharacter = { ...start, maAdj: { accy: none, min: none, max: none } };
  HUNT_MARTIAL.forEach((attack, i) => {
    const row = rows[i];
    if (!row) return;
    const sheet = buildSheet(D, char, gear);
    const type: HuntAttackType = i === 0 ? 1 : i === 1 ? 2 : 3;
    const swing = (key: 'minAdj' | 'maxAdj', d: number): ReturnType<typeof calculateAttack> => {
      const ma = { ...sheet.ma, [key]: setAt(sheet.ma[key], i, d) };
      return calculateAttack(D, { ...sheet, ma }, type, 0, 0, 0, 0);
    };
    const plain = swing('minAdj', 0);
    if (!plain) return;
    // The nearest figure, and of two as near the smaller adjustment.
    const fit = (key: 'minAdj' | 'maxAdj', field: 'dMin' | 'dMax', want: number): number => {
      let best = 0;
      let miss = Infinity;
      for (let d = -MARTIAL_FIT_SPAN; d <= MARTIAL_FIT_SPAN; d++) {
        const tried = swing(key, d);
        if (!tried) continue;
        const off = Math.abs(tried[field] - want);
        if (off < miss || (off === miss && Math.abs(d) < Math.abs(best))) {
          miss = off;
          best = d;
        }
      }
      return best;
    };
    char = {
      ...char,
      maAdj: {
        accy: setAt(char.maAdj.accy, i, row.accuracy - plain.accy),
        max: setAt(char.maAdj.max, i, fit('maxAdj', 'dMax', row.max)),
        min: setAt(char.maAdj.min, i, fit('minAdj', 'dMin', row.min))
      }
    };
    found.push({ kind: 'martial', attack, ...row });
  });
  return { char, found };
}

/** The `Attack` row's share of accuracy, range and crits past what the sheet adds up to. */
function attackRow(
  D: HuntData,
  sheet: HuntSheet,
  weapon: HuntItem,
  row: HuntStatedAttack
): Partial<Record<HuntAdjKey, number>> {
  // A source that keeps only the total takes quick and deadly's share from the simulator's own swing.
  const quick = row.quick ?? calculateAttack(D, sheet, 5, 0, 0, 0)?.qnd ?? 0;
  return {
    accy: row.accuracy - sheet.accuracy,
    minDmg: row.min - (weapon.mn + sheet.minDmg),
    maxDmg: row.max - (weapon.mx + sheet.maxDmg),
    crit: row.crits - quick - sheet.critNoQnD
  };
}

/** The `st a` sheet: what the server itself says about accuracy, crits, the swing and the regen ticks. */
function statedFigures(
  D: HuntData,
  start: HuntCharacter,
  gear: HuntGear,
  facts: HuntSheetFacts
): Step {
  const { prev, dodge, attack, manaRegen } = facts;
  if (prev === null && dodge === null && !attack && manaRegen === null) {
    return { char: start, found: [] };
  }
  const found: HuntFound[] = [];
  let char = adjusted(start, {
    prev: 0,
    dodge: 0,
    accy: 0,
    crit: 0,
    maxDmg: 0,
    minDmg: 0,
    mpRegen: 0
  });
  const sheet = buildSheet(D, char, gear);
  if (prev !== null) char = adjusted(char, { prev: prev - sheet.prev });
  if (dodge !== null) char = adjusted(char, { dodge: dodge - sheet.dodge });
  if (manaRegen !== null && sheet.mag) {
    // A resting tick brings no mana of its own: resting triples the health tick only.
    char = { ...adjusted(char, { mpRegen: manaRegen - sheet.mpRegen }), mpRest: manaRegen };
  }
  if (attack && sheet.weapon) {
    char = adjusted(char, attackRow(D, sheet, sheet.weapon, attack));
    const { accuracy, min, max, crits } = attack;
    found.push({ kind: 'attack', accuracy, min, max, crits });
  }
  if (facts.smashRow !== null) char = { ...char, smash: facts.smashRow };
  if (facts.smashRow === true) found.push({ kind: 'smash' });
  // A row printed says the character can backstab, not that it opens with one.
  if (facts.backstabRow === false) char = { ...char, backstab: false };
  const martial = martialRows(D, char, gear, facts.martial);
  found.push(...martial.found);
  if (prev !== null) found.push({ kind: 'prev', value: prev });
  return { char: martial.char, found };
}

/**
 * The simulator's character and gear for a sheet's facts, starting from what
 * was held before: a fact the sheet does not state leaves its field as it was.
 */
export function characterFromFacts(
  D: HuntData,
  start: HuntCharacter,
  startGear: HuntGear,
  facts: HuntSheetFacts
): HuntDerived {
  const found: HuntFound[] = [];
  const who = identity(D, start, facts);
  found.push(...who.found);
  let char = who.char;
  let gear = startGear;
  let missing: readonly string[] = [];
  if (facts.items !== null) {
    const held = heldItems(D, facts.items);
    gear = held.gear;
    missing = held.missing;
    char = { ...char, owned: held.owned };
    found.push({ kind: 'worn', count: Object.keys(held.gear).length });
  }
  const stated = STAT_KEYS.some((k) => facts.stats[k] !== null);
  const armour = facts.ac !== null && facts.dr !== null;
  if (stated || armour || facts.maxHits !== null) char = { ...char, adj: NO_ADJ };
  for (const step of [baseStats, sheetFigures, statedFigures]) {
    const next = step(D, char, gear, facts);
    char = next.char;
    found.push(...next.found);
  }
  return { char, gear, found, missing };
}
