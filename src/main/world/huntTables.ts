/**
 * The header's `hunt` read back at load (format 88, `huntIndex.ts`): each row
 * becomes the typed row the simulator reads or the whole section is refused.
 * A table with one unreadable row is not rated from, since a monster missing
 * from a lair would price the lair as easier than it is.
 * Read from the file's first line alone, so the simulator's worker never
 * loads the rooms.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

import {
  HUNT_ONE_ROOMS,
  type HuntAbility,
  type HuntClass,
  type HuntFoeAttack,
  type HuntFoeBetween,
  type HuntItem,
  type HuntMonster,
  type HuntRace,
  type HuntSpell,
  type HuntOneRoom
} from '../../shared/huntData';
import { isRecord } from '../../shared/values';
import type { BuiltHunt, BuiltHuntLair } from './huntIndex';
import { headerOf } from './realmHeader';

type Row = Record<string, unknown>;

/**
 * The format the header's `hunt` last changed at. An older file's is not
 * read: its monsters are the lair monsters alone, so a ground made while
 * playing would be priced without the monsters it holds.
 */
export const HUNT_FORMAT = 88;

/** A realm file's tables; `old` where the file was converted before `HUNT_FORMAT`, and so gives none. */
export interface HuntTablesRead {
  readonly tables: BuiltHunt | null;
  readonly old: boolean;
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** The named fields as numbers, or null where one is missing or not a number. */
function numbers<K extends string>(row: Row, keys: readonly K[]): Record<K, number> | null {
  const out: Partial<Record<K, number>> = {};
  for (const key of keys) {
    const value = row[key];
    if (!finite(value)) return null;
    out[key] = value;
  }
  return out as Record<K, number>;
}

function list<T>(value: unknown, read: (entry: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const out: T[] = [];
  for (const entry of value) {
    const got = read(entry);
    if (got === null) return null;
    out.push(got);
  }
  return out;
}

const numberOf = (value: unknown): number | null => (finite(value) ? value : null);
const stringOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const pairOf = (value: unknown): [number, number] | null =>
  Array.isArray(value) && value.length === 2 && finite(value[0]) && finite(value[1])
    ? [value[0], value[1]]
    : null;
const abilities = (value: unknown): HuntAbility[] | null => list(value, pairOf);

const CLASS_FIELDS = ['n', 'combat', 'wt', 'at', 'mag', 'mlvl'] as const;
const ITEM_FIELDS = [
  'n',
  't',
  'w',
  'ac',
  'dr',
  'mn',
  'mx',
  'sp',
  'acc',
  'sr',
  'enc',
  'wt',
  'at',
  'lim'
] as const;
const MONSTER_FIELDS = [
  'n',
  'ac',
  'dr',
  'mr',
  'exp',
  'xm',
  'hp',
  'en',
  'hpr',
  'bs',
  'fol',
  'al',
  'und',
  'lim',
  'bd',
  'ba'
] as const;
const ATTACK_FIELDS = ['t', 'acc', 'pct', 'min', 'max', 'en', 'hs'] as const;
const BETWEEN_FIELDS = ['s', 'pct', 'lvl'] as const;
const SPELL_FIELDS = [
  'mnb',
  'mxb',
  'mni',
  'mnl',
  'mxi',
  'mxl',
  'dur',
  'di',
  'dl',
  'cap',
  'req',
  'res',
  'at',
  'en',
  'mana',
  'diff',
  'tg',
  'mag',
  'mlvl',
  'lrn'
] as const;
const LAIR_FIELDS = ['n', 'delay', 'walk'] as const;

function classOf(value: unknown): HuntClass | null {
  if (!isRecord(value)) return null;
  const figures = numbers(value, CLASS_FIELDS);
  const name = stringOf(value['name']);
  const ab = abilities(value['ab']);
  return figures === null || name === null || ab === null ? null : { ...figures, name, ab };
}

function raceOf(value: unknown): HuntRace | null {
  if (!isRecord(value)) return null;
  const n = numberOf(value['n']);
  const name = stringOf(value['name']);
  const ab = abilities(value['ab']);
  return n === null || name === null || ab === null ? null : { n, name, ab };
}

function itemOf(value: unknown): HuntItem | null {
  if (!isRecord(value)) return null;
  const figures = numbers(value, ITEM_FIELDS);
  const name = stringOf(value['name']);
  const ab = abilities(value['ab']);
  const cr = list(value['cr'], numberOf);
  const rr = list(value['rr'], numberOf);
  const neg = list(value['neg'], numberOf);
  if (figures === null || name === null || ab === null) return null;
  if (cr === null || rr === null || neg === null) return null;
  return { ...figures, name, ab, cr, rr, neg };
}

/** A slot the monster does not use is written as null and read back as null. */
const EMPTY = Symbol('empty slot');

function slots<T>(value: unknown, read: (row: Row) => T | null): Array<T | null> | null {
  const read1 = (entry: unknown): T | typeof EMPTY | null =>
    entry === null ? EMPTY : isRecord(entry) ? read(entry) : null;
  const got = list(value, read1);
  return got === null ? null : got.map((entry) => (entry === EMPTY ? null : entry));
}

function attackOf(row: Row): HuntFoeAttack | null {
  const figures = numbers(row, ATTACK_FIELDS);
  const name = stringOf(row['name']);
  return figures === null || name === null ? null : { ...figures, name };
}

const betweenOf = (row: Row): HuntFoeBetween | null => numbers(row, BETWEEN_FIELDS);

function monsterOf(value: unknown): HuntMonster | null {
  if (!isRecord(value)) return null;
  const figures = numbers(value, MONSTER_FIELDS);
  const name = stringOf(value['name']);
  const ab = abilities(value['ab']);
  const att = slots(value['att'], attackOf);
  const mid = slots(value['mid'], betweenOf);
  if (figures === null || name === null || ab === null || att === null || mid === null) return null;
  return { ...figures, name, ab, att, mid };
}

function spellOf(value: unknown): HuntSpell | null {
  if (!isRecord(value)) return null;
  const figures = numbers(value, SPELL_FIELDS);
  const name = stringOf(value['name']);
  const sh = stringOf(value['sh']);
  const cls = stringOf(value['cls']);
  const ab = abilities(value['ab']);
  if (figures === null || name === null || sh === null || cls === null || ab === null) return null;
  return { ...figures, name, sh, cls, ab };
}

/** A row's `via` as the field to spread: nothing for a lair group, null for a kind this version does not know. */
function viaOf(value: unknown): { readonly via?: HuntOneRoom } | null {
  if (value === undefined) return {};
  const via = HUNT_ONE_ROOMS.find((one) => one === value);
  return via === undefined ? null : { via };
}

function lairOf(value: unknown): BuiltHuntLair | null {
  if (!isRecord(value)) return null;
  const figures = numbers(value, LAIR_FIELDS);
  const g = stringOf(value['g']);
  const name = stringOf(value['name']);
  const names = list(value['names'], stringOf);
  const rs = list(value['rs'], stringOf);
  const mobs = list(value['mobs'], numberOf);
  const maxes = list(value['maxes'], pairOf);
  const delays = list(value['delays'], pairOf);
  const near = list(value['near'], pairOf);
  const via = viaOf(value['via']);
  if (figures === null || g === null || name === null || names === null || rs === null) return null;
  if (mobs === null || maxes === null || delays === null || near === null) return null;
  if (via === null) return null;
  return { ...figures, g, name, names, rs, mobs, maxes, delays, near, ...via };
}

/** The header's `hunt` as the simulator's tables, or null where it is absent or any row is unreadable. */
export function readHunt(value: unknown): BuiltHunt | null {
  if (!isRecord(value)) return null;
  const rules = value['rules'];
  if (rules !== 'gmud' && rules !== 'mmud') return null;
  const classes = list(value['classes'], classOf);
  const races = list(value['races'], raceOf);
  const items = list(value['items'], itemOf);
  const monsters = list(value['monsters'], monsterOf);
  const lairs = list(value['lairs'], lairOf);
  if (classes === null || races === null || items === null) return null;
  if (monsters === null || lairs === null || !isRecord(value['spells'])) return null;
  const spells: Record<number, HuntSpell> = {};
  for (const [id, row] of Object.entries(value['spells'])) {
    const spell = spellOf(row);
    if (spell === null || !Number.isInteger(Number(id))) return null;
    spells[Number(id)] = spell;
  }
  return { rules, classes, races, items, monsters, spells, lairs };
}

/** The hunt tables of a realm file, or null where there is no file, no header, no tables or an older format. */
export const huntTablesIn = (file: string): BuiltHunt | null => huntTablesRead(file).tables;

/** `huntTablesIn`, saying where the file gave none for its age. */
export function huntTablesRead(file: string): HuntTablesRead {
  if (!fs.existsSync(file)) return { tables: null, old: false };
  const text = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
  const end = text.indexOf('\n');
  const header = headerOf(end === -1 ? text : text.slice(0, end));
  if (header !== null && header.v < HUNT_FORMAT) return { tables: null, old: true };
  return { tables: readHunt(header?.['hunt']), old: false };
}
