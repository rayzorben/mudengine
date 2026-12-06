/**
 * Sorting a ganghouse (`HouseSort`): which category an item belongs to, read
 * only off its row in the realm database, and which room holds each
 * category, laid out from the house's rooms in walking order. Neither step
 * knows an item or a room by name. See `mudengine-automation` ›
 * `parts/gear.md` › *Sorting the ganghouse*.
 */
import { ARMOUR_TYPE, WEAPON_CLASS, WORN_SLOT, type ItemKind } from './items';
import type { RoomId } from './world';

/**
 * Every category, in the order the rooms take them from the door (P5): the
 * least worth stealing nearest, and kindred gear side by side, so class gear
 * sits beside the armour its class wears.
 */
export const SORT_CATEGORIES = [
  'junk',
  'misc',
  'consumables',
  'priest',
  'cloth',
  'mage',
  'blunt',
  'blades',
  'keys',
  'rings',
  'trinkets',
  'druid',
  'leather',
  'ninja',
  'scale',
  'plate'
] as const;

export type SortCategory = (typeof SORT_CATEGORIES)[number];

/** The rule that placed an item, for the console and the activity log. */
export type SortRule =
  | 'key'
  | 'junk'
  | 'consumable'
  | 'wand'
  | 'ring'
  | 'class'
  | 'armour'
  | 'weapon'
  | 'worn'
  | 'other';

/** The fields of an item's row the rules read. */
export interface SortRow {
  kind: ItemKind | null;
  /** `Items.Worn`. */
  worn: number | null;
  /** `Items.ArmourType`. */
  armourKind: number | null;
  /** `Items.WeaponType`. */
  weaponKind: number | null;
  weaponMax: number | null;
  uses: number | null;
  /** It carries a `CastsSp` ability. */
  castsSpell: boolean;
  /** The classes it is limited to, lower-cased; empty is every class. */
  classes: readonly string[];
  /** The most any shop restocks of it at a time; 0 where none does. */
  shelfMax: number;
}

/** The thresholds the rules read (`tuning.houseSort`). */
export interface SortLimits {
  /** A shop restocking this many or more at a time makes it junk (R3). */
  junkShelf: number;
  /** Limited to this many classes or fewer, it is class gear (R7). */
  classGearMax: number;
  /** A charged weapon that casts a spell and hits for this or less is a wand (R5). */
  wandMaxDamage: number;
}

/**
 * The classes with a room, checked in this order (R7): gear shared by several
 * goes to the first. Every other class's gear falls through to its armour or
 * weapon type.
 */
export const CLASS_ROOMS: ReadonlyArray<readonly [string, SortCategory]> = [
  ['mage', 'mage'],
  ['druid', 'druid'],
  ['priest', 'priest'],
  ['ninja', 'ninja'],
  ['mystic', 'ninja'],
  ['bard', 'leather']
];

/** The slots that are rings and earrings (R6), by `WORN_SLOT`'s words. */
const RING_SLOTS: ReadonlySet<string> = new Set(['Finger', 'Ears']);

/** What each `ARMOUR_TYPE` word is stored with (R8); `none` is no armour type. */
const ARMOUR_ROOMS: Readonly<Record<string, SortCategory>> = {
  plate: 'plate',
  scale: 'scale',
  chain: 'scale',
  'studded leather': 'leather',
  'rigid leather': 'leather',
  feather: 'leather',
  leather: 'leather',
  ninja: 'ninja',
  cloth: 'cloth'
};

/** The first rule an item's row answers to, R2 to R11; R1 (placed by the realm) is the caller's. */
export function sortCategory(
  row: SortRow,
  limits: SortLimits
): { category: SortCategory; rule: SortRule } {
  if (row.kind === 'key') return { category: 'keys', rule: 'key' };
  if (row.shelfMax >= limits.junkShelf) return { category: 'junk', rule: 'junk' };
  if (row.kind === 'drink' || row.kind === 'scroll') {
    return { category: 'consumables', rule: 'consumable' };
  }
  const charged = (row.uses ?? 0) > 0;
  if (row.kind === 'weapon' && charged && row.castsSpell) {
    if ((row.weaponMax ?? Infinity) <= limits.wandMaxDamage) {
      return { category: 'consumables', rule: 'wand' };
    }
  }
  const slot = row.worn === null ? undefined : WORN_SLOT[row.worn];
  if (row.kind === 'armour' && slot !== undefined && RING_SLOTS.has(slot)) {
    return { category: 'rings', rule: 'ring' };
  }
  if (row.classes.length > 0 && row.classes.length <= limits.classGearMax) {
    const room = CLASS_ROOMS.find(([name]) => row.classes.includes(name));
    if (room !== undefined) return { category: room[1], rule: 'class' };
  }
  if (row.kind === 'armour') {
    const word = row.armourKind === null ? undefined : ARMOUR_TYPE[row.armourKind];
    const armour = word === undefined ? undefined : ARMOUR_ROOMS[word];
    return armour === undefined
      ? { category: 'trinkets', rule: 'worn' }
      : { category: armour, rule: 'armour' };
  }
  const weapon = row.weaponKind === null ? undefined : WEAPON_CLASS[row.weaponKind];
  if (row.kind === 'weapon' && weapon !== undefined) {
    return { category: weapon.damage === 'blunt' ? 'blunt' : 'blades', rule: 'weapon' };
  }
  return { category: 'misc', rule: 'other' };
}

/**
 * The folds for a house with fewer rooms than categories (P6), in order: the
 * first category goes into the second's room.
 */
export const SORT_MERGES: ReadonlyArray<readonly [SortCategory, SortCategory]> = [
  ['trinkets', 'rings'],
  ['priest', 'cloth'],
  ['mage', 'cloth'],
  ['ninja', 'leather'],
  ['druid', 'leather'],
  ['blades', 'blunt'],
  ['scale', 'plate'],
  ['misc', 'consumables'],
  ['cloth', 'leather'],
  ['keys', 'rings'],
  ['rings', 'blunt'],
  ['plate', 'leather'],
  ['junk', 'consumables']
];

/** One storage room as the layout reads it. */
export interface SortRoom {
  room: RoomId;
  /** A lair of the house's guardians is here (`WorldRoom.lair`). */
  guarded: boolean;
}

/** A room and every category it holds; `category` names it. */
export interface HousePin {
  room: RoomId;
  category: SortCategory;
  holds: SortCategory[];
}

export interface HouseLayout {
  pins: HousePin[];
  /** Rooms that hold nothing: the first past the door, and any left over. */
  spare: RoomId[];
}

/**
 * The pins for a house's storage rooms in walking order, the first being the
 * room past the door (P4 to P6). That room is spare; keys go to the first
 * room with no guardians; the rest take the categories in order, folded by
 * `SORT_MERGES` until they fit.
 */
export function houseLayout(rooms: readonly SortRoom[]): HouseLayout {
  const [first, ...rest] = rooms;
  if (first === undefined) return { pins: [], spare: [] };
  const keyRoom = rest.find((each) => !each.guarded) ?? null;
  const open = rest.filter((each) => each !== keyRoom);
  const holds = new Map<SortCategory, SortCategory[]>(SORT_CATEGORIES.map((c) => [c, [c]]));
  let order: SortCategory[] = SORT_CATEGORIES.filter((c) => keyRoom === null || c !== 'keys');
  for (const [from, into] of SORT_MERGES) {
    if (order.length <= open.length) break;
    if (!order.includes(from) || !order.includes(into)) continue;
    holds.set(into, [...(holds.get(into) ?? []), ...(holds.get(from) ?? [])]);
    order = order.filter((c) => c !== from);
  }
  const pins: HousePin[] = [];
  if (keyRoom !== null) pins.push({ room: keyRoom.room, category: 'keys', holds: ['keys'] });
  open.slice(0, order.length).forEach((each, at) => {
    const category = order[at]!;
    pins.push({ room: each.room, category, holds: holds.get(category) ?? [category] });
  });
  return { pins, spare: [first.room, ...open.slice(order.length).map((each) => each.room)] };
}

/** A house to sort: its storage rooms in walking order and what each holds. */
export interface HouseSortPlan {
  /** The house's number on its keys. */
  house: number;
  rooms: RoomId[];
  layout: HouseLayout;
}

/** Where an item lying in a room goes: a category's room, nowhere, or unknown. */
export type SortPlace =
  | { kind: 'home'; category: SortCategory; rule: SortRule }
  /** Placed on this floor by the realm, or fixed to it. */
  | { kind: 'stays' }
  /** No one row of the realm answers to the name, so nothing says what it is. */
  | { kind: 'unknown' };

/** The room that holds `category`, or null where the layout could fit none. */
export function homeOf(layout: HouseLayout, category: SortCategory): RoomId | null {
  return layout.pins.find((pin) => pin.holds.includes(category))?.room ?? null;
}
