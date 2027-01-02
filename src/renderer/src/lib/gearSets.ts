/**
 * The equipment sets as the Gear page draws them: the situations down the
 * side, and one set laid over the body's slots. Pure, so the component holds
 * only what is selected. See `mudengine-settings` › `parts/pages.md`.
 */
import type { GearSet, GearWhen } from '@shared/gear';
import type { GearSetChoices } from '@shared/gearSetChoices';
import { WORN_SLOT, placesIn, sameItem, sameSlot } from '@shared/items';

/** One place on the body: a slot as `WORN_SLOT` words it, and which of its places. */
export interface BodyPlace {
  key: string;
  slot: string;
  place: number;
}

/**
 * `Items.Worn` codes in the order the body is drawn, three to a row, head to
 * feet with the hands last. A code of two places (`WORN_SLOT_HOLDS`) is
 * listed twice. The lit light's slot is left out: `AutoLight` owns it.
 */
const BODY_CODES = [15, 2, 19, 8, 11, 7, 6, 10, 14, 3, 9, 14, 1, 5, 4, 12, 16, 4] as const;

export const BODY: readonly BodyPlace[] = BODY_CODES.map((code, at) => {
  const place = BODY_CODES.slice(0, at).filter((each) => each === code).length;
  const slot = WORN_SLOT[code] ?? '';
  return { key: place === 0 ? slot : `${slot}/${place + 1}`, slot, place };
});

/** Every code the body draws with the places it holds, for the test that keeps the two lists together. */
export const BODY_PLACES: ReadonlyMap<number, number> = new Map(
  [...new Set(BODY_CODES)].map((code) => [code, placesIn(code)])
);

/** When a set applies: its `when`, and the monster of a fighting set or blank. */
export interface Situation {
  when: GearWhen;
  mob: string;
}

/** The default set's situation, where the page opens. */
export const DEFAULT_SITUATION: Situation = { when: 'default', mob: '' };

/** A monster's name as two sets are told apart by it. */
const fold = (text: string): string => text.trim().toLowerCase();

export function sameSituation(a: Situation, b: Situation): boolean {
  return a.when === b.when && fold(a.mob) === fold(b.mob);
}

/**
 * The situations down the rail in the order they are checked (the user,
 * 2026-12-15): the default set first, since it is the kit the others swap
 * into, then moving, resting for mana and for HP, and backstab. A fighting
 * set is listed per monster.
 */
const RAIL: readonly Exclude<GearWhen, 'fighting'>[] = [
  'default',
  'moving',
  'resting-mana',
  'resting-hp',
  'backstab'
];

/**
 * The situations to list: the five, then a fighting set for each monster the
 * sets name or the player has just added, each once.
 */
export function situationsOf(sets: readonly GearSet[], added: readonly string[]): Situation[] {
  const listed: Situation[] = RAIL.map((when) => ({ when, mob: '' }));
  const monsters = [
    ...sets.filter((set) => set.when === 'fighting').map((set) => set.mob),
    ...added
  ];
  for (const mob of monsters) {
    const each: Situation = { when: 'fighting', mob: mob.trim() };
    if (each.mob.length > 0 && !listed.some((known) => sameSituation(known, each))) {
      listed.push(each);
    }
  }
  return listed;
}

/** The set that applies in a situation: the first, as `overlayFor` takes it. */
export function setFor(sets: readonly GearSet[], at: Situation): GearSet | undefined {
  return sets.find((set) => sameSituation(set, at));
}

/** A place on the body with what a set puts there and what is worn there now. */
export interface Tile extends BodyPlace {
  /** The set's item for this place, or null where it names none. */
  item: string | null;
  /** What is worn here now; null is nothing, or an inventory nobody has read (`Laid.read`). */
  worn: string | null;
}

export interface Laid {
  tiles: Tile[];
  /** The set's items no slot is known for. */
  other: string[];
  /** Whether the inventory was read, so a null `worn` is an empty slot. */
  read: boolean;
}

/** The slot of a name: the inventory's row first, then the realm's answer for a saved set. */
function slotFor(name: string, choices: GearSetChoices | null): string | null {
  const carried = choices?.carried?.find((each) => sameItem(each.name, name));
  if (carried !== undefined) return carried.slot;
  const saved = Object.entries(choices?.slots ?? {}).find(([each]) => sameItem(each, name));
  return saved?.[1] ?? null;
}

/**
 * A set's items laid over the body.
 *
 * `held` is the place being typed into: its item stays there while the name
 * is half typed and no slot answers for it. An item worn now takes the place
 * it is worn in, so a set naming the second ring is drawn on that finger.
 */
export function layOut(
  wear: readonly string[],
  choices: GearSetChoices | null,
  held: { key: string; item: string } | null = null
): Laid {
  const worn = new Map<string, string>();
  for (const each of choices?.carried ?? []) {
    if (!each.worn) continue;
    const free = BODY.find((place) => sameSlot(place.slot, each.slot) && !worn.has(place.key));
    if (free !== undefined) worn.set(free.key, each.name);
  }
  const laid = new Map<string, string>();
  const other: string[] = [];
  const names = wear.filter((name) => name.trim().length > 0);
  if (held !== null && names.includes(held.item)) laid.set(held.key, held.item);
  for (const name of names) {
    if (held !== null && name === held.item && laid.get(held.key) === name) continue;
    const slot = slotFor(name, choices);
    const places = BODY.filter((place) => slot !== null && sameSlot(place.slot, slot));
    const wornAt = (key: string): boolean => sameItem(worn.get(key) ?? '', name);
    const free =
      places.find((place) => !laid.has(place.key) && wornAt(place.key)) ??
      places.find((place) => !laid.has(place.key));
    if (free === undefined) other.push(name);
    else laid.set(free.key, name);
  }
  return {
    tiles: BODY.map((place) => ({
      ...place,
      item: laid.get(place.key) ?? null,
      worn: worn.get(place.key) ?? null
    })),
    other,
    read: choices?.carried != null
  };
}

/** The carried items that go in a tile's slot and are not already in the set or worn there. */
export function choicesFor(
  tile: Tile,
  wear: readonly string[],
  choices: GearSetChoices | null
): string[] {
  const taken = [...wear.filter((name) => name !== tile.item), tile.worn ?? ''];
  return (choices?.carried ?? [])
    .filter((each) => sameSlot(each.slot, tile.slot))
    .map((each) => each.name)
    .filter((name) => !taken.some((each) => each.length > 0 && sameItem(each, name)));
}

/**
 * The sets with `value` in place of `item` in a situation's set: appended
 * where `item` is null, removed where `value` is blank. A set is made when
 * the situation has none, under `name`, and dropped when its last item goes,
 * since the file keeps no empty set (`normalizeGear`).
 */
export function withItem(
  sets: readonly GearSet[],
  at: Situation,
  name: string,
  item: string | null,
  value: string
): GearSet[] {
  const set = setFor(sets, at);
  const before = set?.wear ?? [];
  const wear =
    item === null ? [...before, value] : before.map((each) => (each === item ? value : each));
  const next = wear.filter((each) => each.length > 0);
  if (set === undefined) {
    return next.length === 0
      ? [...sets]
      : [...sets, { name, when: at.when, mob: at.mob, wear: next }];
  }
  if (next.length === 0) return sets.filter((each) => each !== set);
  return sets.map((each) => (each === set ? { ...set, wear: next } : each));
}

/** The sets without any for a situation, a later one the first shadows included. */
export function withoutSet(sets: readonly GearSet[], at: Situation): GearSet[] {
  return sets.filter((set) => !sameSituation(set, at));
}

/**
 * The set's items the inventory does not hold, as named; none while the
 * inventory is unread, since an unread pack is not an empty one. An item held
 * with no known slot is not missing.
 */
export function missingFrom(wear: readonly string[], choices: GearSetChoices | null): string[] {
  if (choices?.carried == null) return [];
  const held = [...choices.carried.map((each) => each.name), ...choices.unplaced];
  return wear.filter(
    (name) => name.trim().length > 0 && !held.some((each) => sameItem(each, name))
  );
}

/**
 * The default set with what is worn now in each slot it leaves empty, so the
 * kit it names is what the character has on. Nothing changes while the
 * inventory is unread.
 */
export function filledFromWorn(
  sets: readonly GearSet[],
  tiles: readonly Tile[],
  name: string
): GearSet[] {
  const at = DEFAULT_SITUATION;
  const wear = setFor(sets, at)?.wear ?? [];
  const added = tiles.flatMap((tile) =>
    tile.item === null &&
    tile.worn !== null &&
    !wear.some((each) => sameItem(each, tile.worn ?? ''))
      ? [tile.worn]
      : []
  );
  return added.reduce((next, item) => withItem(next, at, name, null, item), [...sets]);
}

/** What a set replaces: each tile's worn item under a different set item. */
export function replacedBy(tiles: readonly Tile[]): string[] {
  return tiles.flatMap((tile) =>
    tile.item !== null && tile.worn !== null && !sameItem(tile.item, tile.worn) ? [tile.worn] : []
  );
}
