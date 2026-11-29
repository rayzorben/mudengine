/**
 * The hunting planner's saved characters, as the card keeps them and main
 * writes them: each with its sheet, its gear sets, who it hunts with, the
 * items its searches leave out and the lair and loop it has open, and the
 * card's own filter. `asHuntSaved` reads the document from the window or from
 * disk: a reference to a character that is not in it is dropped, and anything
 * else out of shape refuses the whole document.
 */
import { asHuntCharacter, readHuntGear, type HuntCharacter, type HuntGear } from './huntCharacter';
import { HUNT_PLAN_LIMITS } from './huntPlan';
import { isRecord, sameJson } from './values';

/** The most of each thing the document may hold. */
export const HUNT_SAVED_LIMITS = { chars: 64, sets: 6, nameChars: 80, queryChars: 80 } as const;

export interface HuntSavedSet {
  readonly name: string;
  readonly gear: HuntGear;
}

export interface HuntSavedCharacter {
  readonly id: string;
  readonly name: string;
  /** The hits are worked out from the level and class, nobody having given them. */
  readonly guessed: boolean;
  readonly char: HuntCharacter;
  readonly sets: readonly [HuntSavedSet, ...HuntSavedSet[]];
  /** The open gear set's place in `sets`. */
  readonly active: number;
  /** The other saved characters it hunts with, by id. */
  readonly party: readonly string[];
  /** Item numbers its searches leave out, and whether they leave out every item the realm limits. */
  readonly excluded: readonly number[];
  readonly noLimited: boolean;
  /** The lair open on the card by its id, and the loop by its name; null where none is. */
  readonly lair: string | null;
  readonly loop: string | null;
}

export const HUNT_SORTS = [
  'active',
  'best',
  'exp',
  'out',
  'in',
  'rtk',
  'lairs',
  'rest',
  'name'
] as const;
export type HuntSort = (typeof HUNT_SORTS)[number];

/**
 * What the card lists: the shelf's loops, the lairs (a room seen refilling
 * among them), or the monsters the realm keeps in one room on their own clock.
 */
export const HUNT_KINDS = ['loops', 'lairs', 'singles'] as const;
export type HuntKind = (typeof HUNT_KINDS)[number];

/** Which spots the card lists. */
export interface HuntSavedFilter {
  /** Text a spot's name must hold. */
  readonly q: string;
  /** The least exp an hour. */
  readonly min: number;
  readonly hideUnsafe: boolean;
  /** Leaves out spots the character cannot walk to. */
  readonly hideGated: boolean;
  /** The most of the hour spent resting, and the most of the hits lost a lair, each a percent. */
  readonly maxRest: number;
  readonly maxLoss: number;
}

export interface HuntSaved {
  /** When the card last changed it, in epoch milliseconds. */
  readonly savedAt: number;
  /** The open character's id; null where none is saved. */
  readonly current: string | null;
  readonly chars: readonly HuntSavedCharacter[];
  /** Rounds each monster is simulated for. */
  readonly rounds: number;
  readonly sort: HuntSort;
  readonly kind: HuntKind;
  readonly filter: HuntSavedFilter;
}

/** What a realm nobody has saved a character for starts with. */
export const NO_HUNT_SAVED: HuntSaved = {
  savedAt: 0,
  current: null,
  chars: [],
  rounds: 1500,
  sort: 'active',
  kind: 'loops',
  filter: { q: '', min: 0, hideUnsafe: true, hideGated: true, maxRest: 100, maxLoss: 100 }
};

const textOf = (value: unknown, most: number): string | null =>
  typeof value === 'string' && value.length <= most ? value : null;
const named = (value: unknown, most: number): string | null => {
  const text = textOf(value, most);
  return text === null || text.length === 0 ? null : text;
};
const amount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const whole = (value: unknown, most: number): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= most
    ? value
    : null;
const oneOf = <T extends string>(all: readonly T[], value: unknown): T | null =>
  all.find((one) => one === value) ?? null;
/** A spot the card has open: its id or name, or null where the document holds none. */
const openOf = (value: unknown): string | null | undefined =>
  value === null ? null : (named(value, HUNT_PLAN_LIMITS.idChars) ?? undefined);

function setOf(raw: unknown): HuntSavedSet | null {
  if (!isRecord(raw) || !isRecord(raw['gear'])) return null;
  const name = named(raw['name'], HUNT_SAVED_LIMITS.nameChars);
  return name === null ? null : { name, gear: readHuntGear(raw['gear']) };
}

function setsOf(raw: unknown): HuntSavedCharacter['sets'] | null {
  if (!Array.isArray(raw) || raw.length > HUNT_SAVED_LIMITS.sets) return null;
  const sets: HuntSavedSet[] = [];
  for (const entry of raw) {
    const set = setOf(entry);
    if (set === null) return null;
    sets.push(set);
  }
  const [first, ...rest] = sets;
  return first === undefined ? null : [first, ...rest];
}

function listOf<T>(raw: unknown, most: number, read: (entry: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw) || raw.length > most) return null;
  const out: T[] = [];
  for (const entry of raw) {
    const got = read(entry);
    if (got === null) return null;
    out.push(got);
  }
  return out;
}

function characterOf(raw: unknown): HuntSavedCharacter | null {
  if (!isRecord(raw)) return null;
  const id = named(raw['id'], HUNT_PLAN_LIMITS.idChars);
  const name = named(raw['name'], HUNT_SAVED_LIMITS.nameChars);
  const char = asHuntCharacter(raw['char']);
  const sets = setsOf(raw['sets']);
  if (id === null || name === null || char === null || sets === null) return null;
  const active = whole(raw['active'], sets.length - 1);
  const party = listOf(raw['party'], HUNT_SAVED_LIMITS.chars, (entry) =>
    named(entry, HUNT_PLAN_LIMITS.idChars)
  );
  const excluded = listOf(raw['excluded'], HUNT_PLAN_LIMITS.excluded, (entry) =>
    whole(entry, Number.MAX_SAFE_INTEGER)
  );
  const lair = openOf(raw['lair']);
  const loop = openOf(raw['loop']);
  if (active === null || party === null || excluded === null) return null;
  if (lair === undefined || loop === undefined) return null;
  if (typeof raw['guessed'] !== 'boolean' || typeof raw['noLimited'] !== 'boolean') return null;
  return {
    id,
    name,
    guessed: raw['guessed'],
    char,
    sets,
    active,
    party,
    excluded,
    noLimited: raw['noLimited'],
    lair,
    loop
  };
}

function filterOf(raw: unknown): HuntSavedFilter | null {
  if (!isRecord(raw)) return null;
  const q = textOf(raw['q'], HUNT_SAVED_LIMITS.queryChars);
  const min = amount(raw['min']);
  const maxRest = amount(raw['maxRest']);
  const maxLoss = amount(raw['maxLoss']);
  const { hideUnsafe, hideGated } = raw;
  if (q === null || min === null || maxRest === null || maxLoss === null) return null;
  if (typeof hideUnsafe !== 'boolean' || typeof hideGated !== 'boolean') return null;
  return { q, min, hideUnsafe, hideGated, maxRest, maxLoss };
}

/** The saved document, or null where it is out of shape; see the header for what is dropped. */
export function asHuntSaved(raw: unknown): HuntSaved | null {
  if (!isRecord(raw)) return null;
  const read = listOf(raw['chars'], HUNT_SAVED_LIMITS.chars, characterOf);
  const savedAt = amount(raw['savedAt']);
  const rounds = whole(raw['rounds'], HUNT_PLAN_LIMITS.rounds);
  const sort = oneOf(HUNT_SORTS, raw['sort']);
  const kind = oneOf(HUNT_KINDS, raw['kind']);
  const filter = filterOf(raw['filter']);
  if (read === null || savedAt === null || rounds === null || rounds < 1) return null;
  if (sort === null || kind === null || filter === null) return null;
  const ids = new Set(read.map((one) => one.id));
  // Two characters under one id would make every reference to it mean either.
  if (ids.size !== read.length) return null;
  const chars = read.map((one) => ({
    ...one,
    party: [...new Set(one.party)].filter((id) => id !== one.id && ids.has(id))
  }));
  const current = raw['current'];
  if (current !== null && typeof current !== 'string') return null;
  const open = current !== null && ids.has(current) ? current : (chars[0]?.id ?? null);
  return { savedAt, current: open, chars, rounds, sort, kind, filter };
}

/**
 * What one save changes, by character and by kind, for the activity record:
 * names only, never a figure. `card` is the filters, the sort and the kind
 * listed.
 */
export type HuntSavedChange =
  | { readonly kind: 'added' | 'removed' | 'sheet' | 'gear' | 'settings'; readonly name: string }
  | { readonly kind: 'renamed'; readonly name: string; readonly was: string }
  | { readonly kind: 'card' };

/** What differs between two saved documents, character by character, in the order saved. */
export function savedChanges(before: HuntSaved, after: HuntSaved): HuntSavedChange[] {
  const had = new Map(before.chars.map((one) => [one.id, one]));
  const changes: HuntSavedChange[] = [];
  for (const now of after.chars) {
    const was = had.get(now.id);
    had.delete(now.id);
    if (was === undefined) {
      changes.push({ kind: 'added', name: now.name });
      continue;
    }
    if (was.name !== now.name) changes.push({ kind: 'renamed', name: now.name, was: was.name });
    if (!sameJson(was.char, now.char) || was.guessed !== now.guessed) {
      changes.push({ kind: 'sheet', name: now.name });
    }
    if (!sameJson(was.sets, now.sets) || was.active !== now.active) {
      changes.push({ kind: 'gear', name: now.name });
    }
    const settings = (one: HuntSavedCharacter): unknown => [
      one.party,
      one.excluded,
      one.noLimited,
      one.lair,
      one.loop
    ];
    if (!sameJson(settings(was), settings(now))) changes.push({ kind: 'settings', name: now.name });
  }
  for (const gone of had.values()) changes.push({ kind: 'removed', name: gone.name });
  const card = (one: HuntSaved): unknown => [one.rounds, one.sort, one.kind, one.filter];
  if (!sameJson(card(before), card(after))) changes.push({ kind: 'card' });
  return changes;
}
