/**
 * Who the Hunting card rates: the character on the tab as read from the
 * game, or a saved character. The character on the tab takes its sheet and
 * what it wears from the game, and how it fights, its other gear sets, who it
 * hunts with and the spot it has open from the saved character of its own
 * name, where there is one. Every change is a new saved document
 * (`HuntSaved`), never an edit in place.
 */
import { readHuntCharacter, type HuntCharacter, type HuntGear } from '@shared/huntCharacter';
import type { HuntData } from '@shared/huntData';
import type { HuntMembers } from '@shared/huntPlan';
import type { HuntMemberSpec } from '@shared/huntParty';
import type { HuntSelf } from '@shared/huntRealm';
import {
  HUNT_SAVED_LIMITS,
  type HuntSaved,
  type HuntSavedCharacter,
  type HuntSavedSet
} from '@shared/huntSaved';

/** `HuntPlanState.ratedId` while the character on the tab is rated. */
export const SELF_ID = '';

/** What of a character is how it fights, which the game's sheet does not state. */
const FIGHT_KEYS = [
  'heal',
  'healSpell',
  'healMode',
  'healEvery',
  'buffs',
  'buffsCast',
  'attack',
  'backstab',
  'meditate',
  'restFrom',
  'restTo',
  'drag',
  'dragMax',
  'fleeAt',
  'deathHours',
  'backRank',
  'seenDmg',
  'seenBackstab'
] as const satisfies readonly (keyof HuntCharacter)[];

export interface HuntRated {
  /** The saved character behind it; null for the character on the tab with nothing saved yet. */
  readonly record: HuntSavedCharacter | null;
  /** The character on the tab, whose sheet and worn gear are the game's. */
  readonly self: boolean;
  readonly name: string;
  /** Null for the character on the tab until its sheet has been read. */
  readonly char: HuntCharacter | null;
  /** A blank saved sheet nobody has filled in: nothing is rated for it. */
  readonly guessed: boolean;
  readonly sets: readonly [HuntSavedSet, ...HuntSavedSet[]];
  readonly active: number;
  readonly party: readonly string[];
  readonly excluded: readonly number[];
  readonly noLimited: boolean;
  readonly lair: string | null;
  readonly loop: string | null;
}

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The saved character that carries the tab's character's own settings, by its name. */
export function ownRecord(saved: HuntSaved, name: string | null): HuntSavedCharacter | null {
  if (name === null) return null;
  return saved.chars.find((one) => sameName(one.name, name)) ?? null;
}

/** The game's sheet with how the saved character of that name fights. */
function selfChar(self: HuntSelf, record: HuntSavedCharacter | null): HuntCharacter {
  if (record === null) return self.char;
  const fights: Partial<Record<(typeof FIGHT_KEYS)[number], unknown>> = {};
  for (const key of FIGHT_KEYS) fights[key] = record.char[key];
  return {
    ...self.char,
    ...(fights as Pick<HuntCharacter, (typeof FIGHT_KEYS)[number]>),
    // Smash is learned in play: the sheet shows it only on `st a`, so a tick kept here stands.
    smash: self.char.smash || record.char.smash
  };
}

/** The character on the tab as it is rated; `wearing` names the set the game's gear is. */
function ratedSelf(
  self: HuntSelf | null,
  name: string | null,
  record: HuntSavedCharacter | null,
  wearing: string
): HuntRated {
  const worn: HuntSavedSet = { name: wearing, gear: self?.gear ?? {} };
  const kept = record === null ? [] : record.sets.slice(1);
  return {
    record,
    self: true,
    name: self?.name ?? name ?? '',
    char: self === null ? null : selfChar(self, record),
    guessed: false,
    sets: [worn, ...kept],
    active: record === null ? 0 : Math.min(record.active, kept.length),
    party: record?.party ?? [],
    excluded: record?.excluded ?? [],
    noLimited: record?.noLimited ?? false,
    lair: record?.lair ?? null,
    loop: record?.loop ?? null
  };
}

function ratedSaved(record: HuntSavedCharacter): HuntRated {
  return {
    record,
    self: false,
    name: record.name,
    char: record.char,
    guessed: record.guessed,
    sets: record.sets,
    active: record.active,
    party: record.party,
    excluded: record.excluded,
    noLimited: record.noLimited,
    lair: record.lair,
    loop: record.loop
  };
}

/** Whose figures the card shows: the saved character `ratedId` names, else the character on the tab. */
export function pickRated(
  ratedId: string,
  selfName: string | null,
  saved: HuntSaved
): { readonly record: HuntSavedCharacter | null; readonly self: boolean } {
  const own = ownRecord(saved, selfName);
  const picked = ratedId === SELF_ID ? undefined : saved.chars.find((one) => one.id === ratedId);
  return picked === undefined || picked === own
    ? { record: own, self: true }
    : { record: picked, self: false };
}

/**
 * The rated character from `pickRated`'s answer. It reads nothing else of the
 * saved document, so a filter changing leaves it as it was.
 */
export function ratedFrom(
  record: HuntSavedCharacter | null,
  isSelf: boolean,
  self: HuntSelf | null,
  name: string | null,
  wearing: string
): HuntRated {
  return isSelf || record === null ? ratedSelf(self, name, record, wearing) : ratedSaved(record);
}

/** Who is rated: the saved character `ratedId` names, else the character on the tab. */
export function ratedOf(
  ratedId: string,
  self: HuntSelf | null,
  name: string | null,
  saved: HuntSaved,
  wearing: string
): HuntRated {
  const picked = pickRated(ratedId, self?.name ?? name, saved);
  return ratedFrom(picked.record, picked.self, self, name, wearing);
}

/** The saved characters "Rated for" lists under the character on the tab. */
export function othersOf(saved: HuntSaved, selfName: string | null): HuntSavedCharacter[] {
  const own = ownRecord(saved, selfName);
  return saved.chars.filter((one) => one !== own);
}

/** The gear the rated character is priced in. */
export const activeGear = (rated: HuntRated): HuntGear =>
  (rated.sets[rated.active] ?? rated.sets[0]).gear;

/**
 * The rated character in `gear`, then the saved characters it hunts with in
 * their own open sets: what main is asked to price. Null where the rated
 * character has no sheet. A mate with a blank sheet is left out.
 */
export function membersOf(rated: HuntRated, saved: HuntSaved, gear: HuntGear): HuntMembers | null {
  if (rated.char === null || rated.guessed) return null;
  const lead: HuntMemberSpec = { name: rated.name, char: rated.char, gear };
  const mates = rated.party.flatMap((id): HuntMemberSpec[] => {
    const mate = saved.chars.find((one) => one.id === id);
    if (mate === undefined || mate === rated.record || mate.guessed) return [];
    return [
      { name: mate.name, char: mate.char, gear: (mate.sets[mate.active] ?? mate.sets[0]).gear }
    ];
  });
  return [lead, ...mates];
}

/** A saved character nobody has filled in: the data's first class and race, level 1, every stat 50. */
export function blankCharacter(
  D: HuntData,
  id: string,
  name: string,
  wearing: string
): HuntSavedCharacter {
  const char = readHuntCharacter({
    level: 1,
    cls: D.classes[0]?.n,
    race: D.races[0]?.n,
    align: 'neutral',
    base: { str: 50, agi: 50, int: 50, wil: 50, hea: 50, chm: 50 }
  });
  return {
    id,
    name,
    guessed: true,
    char,
    sets: [{ name: wearing, gear: {} }],
    active: 0,
    party: [],
    excluded: [],
    noLimited: false,
    lair: null,
    loop: null
  };
}

/** An id no saved character has. */
export function freshId(saved: HuntSaved, now: number): string {
  const taken = new Set(saved.chars.map((one) => one.id));
  for (let n = 0; ; n += 1) {
    const id = `c${now.toString(36)}${n === 0 ? '' : `-${n}`}`;
    if (!taken.has(id)) return id;
  }
}

/** `saved` with one character replaced, or added where its id is new. */
export function withCharacter(saved: HuntSaved, record: HuntSavedCharacter): HuntSaved {
  const at = saved.chars.findIndex((one) => one.id === record.id);
  const chars =
    at < 0
      ? [...saved.chars, record]
      : saved.chars.map((one, index) => (index === at ? record : one));
  return { ...saved, chars };
}

/** `saved` without a character, and without it in anyone's party. */
export function withoutCharacter(saved: HuntSaved, id: string): HuntSaved {
  const chars = saved.chars
    .filter((one) => one.id !== id)
    .map((one) => ({ ...one, party: one.party.filter((mate) => mate !== id) }));
  return {
    ...saved,
    chars,
    current: saved.current === id ? (chars[0]?.id ?? null) : saved.current
  };
}

/**
 * The saved character a change to the rated one is written to. The character
 * on the tab gets one of its own name the first time something about it is
 * kept; its sheet there is the game's as last read, which is what another
 * tab rates it by.
 */
export function recordFor(rated: HuntRated, id: string): HuntSavedCharacter | null {
  if (rated.record !== null && !rated.self) return rated.record;
  if (rated.char === null) return rated.record;
  const base: HuntSavedCharacter = rated.record ?? {
    id,
    name: rated.name,
    guessed: false,
    char: rated.char,
    sets: rated.sets,
    active: rated.active,
    party: [],
    excluded: [],
    noLimited: false,
    lair: null,
    loop: null
  };
  return { ...base, char: rated.char, sets: rated.sets, active: rated.active };
}

/** `record` with a gear set of this name holding `gear`, made the open one; the last set gives way at the limit. */
export function withSet(
  record: HuntSavedCharacter,
  name: string,
  gear: HuntGear
): HuntSavedCharacter {
  const set: HuntSavedSet = { name, gear };
  const at = record.sets.findIndex((one) => one.name === name);
  const [first, ...rest] = record.sets;
  if (at === 0) return { ...record, sets: [set, ...rest], active: 0 };
  if (at > 0) {
    return {
      ...record,
      sets: [first, ...rest.map((one, index) => (index === at - 1 ? set : one))],
      active: at
    };
  }
  const room = rest.length + 1 < HUNT_SAVED_LIMITS.sets ? rest : rest.slice(0, -1);
  return { ...record, sets: [first, ...room, set], active: room.length + 1 };
}

/** `record` without the set at `index`; the first set, and the only one, stays. */
export function withoutSet(record: HuntSavedCharacter, index: number): HuntSavedCharacter {
  const [first, ...rest] = record.sets;
  if (index <= 0 || index > rest.length) return record;
  return { ...record, sets: [first, ...rest.filter((_, at) => at !== index - 1)], active: 0 };
}

/** `record` with the set at `index` changed. */
export function withSetAt(
  record: HuntSavedCharacter,
  index: number,
  change: (set: HuntSavedSet) => HuntSavedSet
): HuntSavedCharacter {
  const [first, ...rest] = record.sets;
  if (index === 0) return { ...record, sets: [change(first), ...rest] };
  return {
    ...record,
    sets: [first, ...rest.map((one, at) => (at === index - 1 ? change(one) : one))]
  };
}

/** Both sides of a pairing kept in step: `a` and `b` hunt together, or stop. */
export function withParty(saved: HuntSaved, a: string, b: string, together: boolean): HuntSaved {
  const paired = (record: HuntSavedCharacter, mate: string): HuntSavedCharacter => ({
    ...record,
    party: together
      ? [...new Set([...record.party, mate])]
      : record.party.filter((id) => id !== mate)
  });
  return {
    ...saved,
    chars: saved.chars.map((one) =>
      one.id === a ? paired(one, b) : one.id === b ? paired(one, a) : one
    )
  };
}
