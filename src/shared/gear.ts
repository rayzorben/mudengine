/**
 * What a character was wearing, and what to send to put it back on.
 *
 * `CarriedItem` already says what is in the pack and which of it is in use;
 * what it cannot say is what *was* in a slot. Dying takes everything off — the
 * items stay in the pack — and at that moment `slot` is null on every one of
 * them, because a slot is where the *listing* said something sits and the
 * listing no longer says. So a character standing up after a death has a pack
 * full of kit and nothing that knows which helm was on its head.
 *
 * This is the memory that answers that, and the decisions taken from it. Both
 * pure and both here, in `shared/`, because they are read in main (which sends
 * the commands) and stated in the renderer (which draws the buttons), and a
 * second copy of "which of these can be worn" would have the card offering a
 * button main then refuses.
 */
import {
  abilityValues,
  carriesAbility,
  MAGICAL_ABILITY,
  MAX_LEVEL_ABILITY,
  MIN_LEVEL_ABILITY
} from './abilities';
import { bandWithin, type Alignment } from './alignment';
import type { CarriedItem } from './character';
import { wornCopy, type ItemEntity, type ItemUseRules } from './entities';
import type { TradePart } from './gearWeighing';
import type { UiLookup } from './i18n';
import {
  handsOrder,
  heldWeapon,
  otherHandInTheWay,
  packHandsOf,
  wornAllIn,
  type HandsClash,
  type HandsGive,
  type HandsRow,
  type HandsOf
} from './hands';
import {
  ARMOUR_TYPE,
  OFF_HAND,
  placesOf,
  READIED,
  sameItem,
  sameSlot,
  slotNameOf,
  WEAPON_CLASS,
  WEAPON_HAND,
  WEAPON_TYPE,
  type ItemKind
} from './items';

/**
 * The five things a gear button can ask for.
 *
 * A closed union, checked in main against this list before anything reaches a
 * socket, for the reason `ask` checks its own command: a string arriving from a
 * renderer is a payload, and an unrecognised command on this server is **said
 * out loud in the room**.
 *
 * Each is named for the server's own command family — `Equip` and `Remove`,
 * `Drop` — rather than for what the card calls the button, so that adding an
 * action is choosing a verb the realm already has.
 */
export const GEAR_ACTIONS = ['restore', 'equip-all', 'drop-all', 'equip', 'remove'] as const;

export type GearAction = (typeof GEAR_ACTIONS)[number];

/** One slot and what was last in it. */
export interface WornSlot {
  /** The server's own word — `Head`, `Weapon Hand`. Never one we invented. */
  slot: string;
  /** The item that was in it, as the listing spelled it. */
  item: string;
  /** When it was last seen there. */
  at: number;
  /**
   * Held since a death, until the item comes back or the allowance runs out
   * (todo 82, `gearLocks.ts`). Null is free: the slot learns what is worn.
   */
  locked: GearLock | null;
}

/** When a slot was held, and when its allowance began. */
export interface GearLock {
  at: number;
  /** The first command the player typed after the death; null while there has been none. */
  from: number | null;
}

/**
 * Every slot this character has been seen to fill.
 *
 * **Nothing is ever taken out of it by an item coming off**, which is the whole
 * point: a slot emptied is exactly the state this exists to undo. A slot is
 * only ever *replaced*, by something else being worn in it — which is how
 * swapping a helm by hand quietly re-teaches the loadout, with no second
 * gesture to remember.
 *
 * A slot of two places (`placesOf`: `Finger`, `Wrist`) has an entry for each
 * item seen in it, so the list can name one slot twice.
 */
export type Loadout = readonly WornSlot[];

/**
 * The loadout after a listing.
 *
 * Returns the same reference when nothing moved, so a caller can tell a real
 * change from a status line arriving and skip the write.
 */
export function learnLoadout(held: Loadout, items: readonly CarriedItem[], at: number): Loadout {
  const next = [...held];
  // The entries a worn item accounts for: each is one item's, never two.
  const worn = new Set<number>();
  const inSlot = (slot: string) => (entry: WornSlot) => sameSlot(entry.slot, slot);
  const unsaved: CarriedItem[] = [];

  for (const item of items) {
    /*
     * Both halves are required. `equipped` with no slot is an item in use
     * somewhere no listing has named — the state `CarriedItem.slot` documents
     * as *not* the same question as `equipped` — and filing it under a slot
     * word we do not have would be inventing the one thing this must not.
     */
    if (!item.equipped || item.slot === null) continue;
    const filed = inSlot(item.slot);
    const saved = next.findIndex(
      (entry, index) => !worn.has(index) && filed(entry) && sameItem(entry.item, item.name)
    );
    if (saved >= 0) worn.add(saved);
    else unsaved.push(item);
  }

  let changed = false;
  for (const item of unsaved) {
    if (item.slot === null) continue;
    const filed = inSlot(item.slot);
    const entry: WornSlot = { slot: item.slot, item: item.name, at, locked: null };
    // It replaces an item no longer worn there. A place held since a death
    // keeps the gear it died in (todo 82).
    const replaced = next.findIndex(
      (before, index) => !worn.has(index) && filed(before) && before.locked === null
    );
    const there = next.filter(filed);
    if (replaced >= 0) {
      next[replaced] = entry;
      worn.add(replaced);
    } else if (
      there.length < placesOf(item.slot) &&
      // A finger bare at the death stays bare while the other ring is held.
      there.every((before) => before.locked === null)
    ) {
      worn.add(next.push(entry) - 1);
    } else {
      continue;
    }
    changed = true;
  }

  if (!changed) return held;
  // Ordered by slot so a file written twice from the same facts is the same
  // file, and a diff of one is about what moved.
  return next.sort((a, b) => a.slot.localeCompare(b.slot));
}

/** What a bulk gear action would send, and what it could not do. */
export interface GearPlan {
  /** The commands, in order. Empty when there is nothing to do. */
  commands: string[];
  /**
   * Items named by the loadout that the pack does not hold.
   *
   * Reported rather than silently skipped: after a death the difference
   * between "put back on" and "gone" is the thing the player most needs to
   * know, and a button that quietly did four of six would hide it.
   */
  missing: string[];
  /** How many more there were than the cap allowed. */
  overflow: number;
  /** Items left in the pack because the other hand's stays on (`handsOrder`). */
  clashes: readonly HandsClash[];
}

/** A plan with nothing to do. */
export const NO_GEAR_PLAN: GearPlan = { commands: [], missing: [], overflow: 0, clashes: [] };

/**
 * Put back what was on, from the remembered loadout.
 *
 * Only what is **carried and not in use**. A slot already filled by the right
 * item is left alone — re-wearing it earns `You are already wearing …`, a
 * command spent to be told so — and an item the pack does not hold at all is
 * reported instead of asked for. The light's slot is left out (`kitOf`).
 *
 * `wear` is the server's own `Equip` verb and covers wielding and holding as
 * well (docs/greatermud/commands.md: `ready`, `arm` and `wear` are one
 * command), which is why there is one verb here and not three chosen by slot.
 *
 * Never capped: the saved gear is one item a worn place, and Cretin's fifteen
 * were cut to ten with the rest left in the pack (2026-11-19). A spare ring
 * worn since comes off first where both fingers are full (`roomFor`), and the
 * weapon goes on ahead of the off-hand item (`handsOrder`). Saved gear can name
 * a two-hander and the shield worn before it: whichever is on stays.
 */
export function restorePlan(loadout: Loadout, items: readonly CarriedItem[]): GearPlan {
  const wanted: WornSlot[] = [];
  const missing: string[] = [];
  const kit = new Map<string, string>();

  for (const worn of kitOf(loadout)) {
    const slot = worn.slot.toLowerCase();
    let place = 0;
    while (kit.has(placeIn(slot, place))) place += 1;
    kit.set(placeIn(slot, place), worn.item);
    const held = items.filter((item) => sameItem(item.name, worn.item));
    if (held.length === 0) {
      missing.push(worn.item);
      continue;
    }
    // Already on, somewhere. Not "already on *here*": the server decides which
    // slot an item lands in, and second-guessing it is how a client comes to
    // send `wear` at something it is wearing.
    if (held.some((item) => item.equipped)) continue;
    wanted.push(worn);
  }

  const room = roomFor(kit, items);
  const { steps, clashes } = handsOrder(wanted, items, packHandsOf(items), 'none');
  const commands = steps.flatMap(({ row, off }) => [
    ...takenOff(off),
    ...wearInto(room, row.slot.toLowerCase(), row.item)
  ]);
  return capped(commands, missing, Number.POSITIVE_INFINITY, clashes);
}

/**
 * Put on everything in the pack the realm says can be worn.
 *
 * `wearable` is the realm's own answer — an item with a `Worn` slot in
 * `paradigm.jsonl.gz` — and not a guess from the name or from the kind. Without
 * it this would send `wear healing potion` once per potion, each answered with
 * a refusal, out of the budget a fight is fought with.
 *
 * An item the realm does not know is **not** offered. That is the refuse-
 * rather-than-guess rule: a private realm's own item is exactly the case where
 * the client knows nothing, and a broadcast `wear` is what a wrong guess costs.
 * Nor is a spare of an item already on (`wornCopy`): a second copper ring
 * earns `You are already wearing copper ring!`. Nothing comes off for it, so a
 * two-hander beside a worn shield stays in the pack (`handsOrder`).
 */
export function equipAllPlan(
  items: readonly CarriedItem[],
  wearable: (name: string) => boolean,
  max: number
): GearPlan {
  const on = items.filter((item) => item.equipped);
  const wanted = items.filter(
    (item) => !item.equipped && wearable(item.name) && wornCopy(on, item) === undefined
  );
  const rows = dedupe(wanted.map((item) => item.name)).map((item) => rowFor(item, items));
  const { steps, clashes } = handsOrder(rows, items, packHandsOf(items), 'none');
  return capped(
    steps.map(({ row }) => equip(row.item)),
    [],
    max,
    clashes
  );
}

/** One item. Asked for by the player, what the other hand holds comes off first, a weapon too. */
export function equipOnePlan(
  item: string,
  items: readonly CarriedItem[],
  gives: HandsGive = 'either'
): GearPlan {
  const { steps, clashes } = handsOrder([rowFor(item, items)], items, packHandsOf(items), gives);
  const commands = steps.flatMap(({ row, off }) => [...takenOff(off), equip(row.item)]);
  return { ...NO_GEAR_PLAN, commands, clashes };
}

/** A carried item and the slot the realm or the listing puts it in, '' where neither says. */
function rowFor(item: string, items: readonly CarriedItem[]): HandsRow {
  return { slot: gearSlotOf(items, item, null) ?? '', item };
}

/** The `remove` for what comes off first, or nothing. */
function takenOff(off: string | null): string[] {
  return off === null ? [] : [unequip(off)];
}

/**
 * The whole pack onto the floor.
 *
 * Everything, worn included: `drop` takes an item off on the way down, and a
 * button called *Drop all* that left the kit on would be one nobody could use
 * for the thing it is for. Bounded like every other bulk action here.
 */
export function dropAllPlan(items: readonly CarriedItem[], max: number): GearPlan {
  return capped(
    dedupe(items.map((item) => item.name)).map((name) => `drop ${name}`),
    [],
    max
  );
}

/** The server's verbs for putting an item on and taking it off (`equip`, `unequip`). */
const WEAR = 'wear ';
const REMOVE = 'remove ';

/** One item, put on. The single-row button, and the unit the plans are built of. */
export function equip(item: string): string {
  return `${WEAR}${item}`;
}

/**
 * One item, taken off. Still carried — this is the opposite of `equip`, not of
 * a pick-up.
 *
 * `remove` is the server's own verb (docs/greatermud/commands.md: `rem` …
 * `remove`) and covers unwielding and putting out a lit thing as well as
 * unwearing, exactly as `wear` covers all three going on. So there is one verb
 * here and not three chosen by slot, for the same reason `equip` has one — and
 * **not `drop`**, which would put the kit on the floor of a room anybody
 * standing in can pick it up from.
 */
export function unequip(item: string): string {
  return `${REMOVE}${item}`;
}

/** Whether a command is one `equip` or `unequip` builds: it changes what is worn. */
export function isEquipCommand(command: string): boolean {
  return command.startsWith(WEAR) || command.startsWith(REMOVE);
}

/** Whether an item of this name is on, in whatever slot. */
export function wornNamed(items: readonly CarriedItem[], name: string): boolean {
  return items.some((item) => item.equipped && sameItem(item.name, name));
}

/**
 * Whether the pack shows what a `wear` or `remove` asked for: the item worn,
 * or no longer worn. A command neither verb built is never answered by the pack.
 */
export function equipAnswered(command: string, items: readonly CarriedItem[]): boolean {
  const worn = (name: string): boolean => wornNamed(items, name);
  if (command.startsWith(WEAR)) return worn(command.slice(WEAR.length));
  if (command.startsWith(REMOVE)) return !worn(command.slice(REMOVE.length));
  return false;
}

/**
 * The worn items each of `commands`, sent and not yet answered, takes off:
 * what a `remove` names, and everything worn in the slot a `wear` fills.
 */
export function comingOff(
  commands: readonly string[],
  items: readonly CarriedItem[],
  slotOf: (name: string) => string | null
): string[] {
  const takes = (command: string, item: CarriedItem): boolean => {
    if (command.startsWith(REMOVE)) return sameItem(item.name, command.slice(REMOVE.length));
    if (!command.startsWith(WEAR)) return false;
    const into = slotOf(command.slice(WEAR.length));
    return into !== null && item.slot !== null && sameSlot(item.slot, into);
  };
  return items
    .filter((item) => item.equipped && commands.some((command) => takes(command, item)))
    .map((item) => item.name);
}

/**
 * The pack as it reads once each of `going` is worn: on, and what fills a
 * one-place slot off. Which of two rings comes off is the server's, so both
 * stay on. The same array where nothing changes.
 */
export function wornOnceOn(
  items: CarriedItem[],
  going: readonly string[],
  slotOf: (name: string) => string | null
): CarriedItem[] {
  return going.reduce((pack, name) => {
    const slot = slotOf(name);
    const copy = pack.find((item) => sameItem(item.name, name));
    if (slot === null || copy === undefined || equipAnswered(equip(name), pack)) return pack;
    const only = placesOf(slot) === 1;
    return pack.map((item) => {
      if (item === copy) return { ...item, slot, equipped: true };
      const replaced = only && item.equipped && item.slot !== null && sameSlot(item.slot, slot);
      return replaced ? { ...item, slot: null, equipped: false } : item;
    });
  }, items);
}

/** Whether `command` wears an item over one of `going`, in a slot with one place. */
export function wearsOver(
  command: string,
  going: readonly string[],
  slotOf: (name: string) => string | null
): boolean {
  if (going.length === 0 || !command.startsWith(WEAR)) return false;
  const into = slotOf(command.slice(WEAR.length));
  if (into === null || placesOf(into) > 1) return false;
  return going.some((name) => sameSlot(slotOf(name) ?? '', into));
}

/**
 * Whether any worn slot but the light's is recorded.
 *
 * The button is pressed to make sure the gear is on (user, 2026-10-03, todo
 * 18), so it is lit with everything already on, and a press with nothing to
 * do says so. Greyed that way, it read as a button that never worked.
 */
export function canRestore(loadout: Loadout): boolean {
  return kitOf(loadout).length > 0;
}

/**
 * The recorded slots re-equipping puts back, which is all of them but
 * `Readied`: the light is `AutoLight`'s, which lights one only when the room
 * needs it (user, 2026-10-03, todo 18). Re-equipping would light a torch in
 * daylight.
 */
function kitOf(loadout: Loadout): Loadout {
  return loadout.filter((worn) => worn.slot.toLowerCase() !== READIED.toLowerCase());
}

/**
 * Two of one name is one command.
 *
 * `wear padded gloves` with a spare pair puts one pair on; asking twice puts
 * the spare on the same hands, which the server refuses, out loud.
 */
function dedupe(names: readonly string[]): string[] {
  const seen: string[] = [];
  for (const name of names) {
    if (seen.some((held) => sameItem(held, name))) continue;
    seen.push(name);
  }
  return seen;
}

function capped(
  commands: string[],
  missing: string[],
  max: number,
  clashes: readonly HandsClash[] = []
): GearPlan {
  if (commands.length === 0 && missing.length === 0 && clashes.length === 0) return NO_GEAR_PLAN;
  return {
    commands: commands.slice(0, Math.max(0, max)),
    missing,
    overflow: Math.max(0, commands.length - Math.max(0, max)),
    clashes
  };
}

/**
 * The half of a `WorldItem` that decides whether it can go on.
 *
 * Structural rather than an import of `WorldItem` itself, and deliberately:
 * `world.ts` is the realm's whole vocabulary and this file is read by the
 * renderer, by main and by tests that have no realm at all. Naming the four
 * fields is also what makes a test case one line instead of a whole item.
 */
export interface EquipRestrictions {
  /** Where it is worn. Absent for a thing that is not kit — a glass jug. */
  slot?: string;
  /** Classes allowed it, as row ids. Empty or absent restricts nobody. */
  classes?: readonly number[];
  /** Races allowed it, as row ids. */
  races?: readonly number[];
  /** The level the realm requires. */
  minLevel?: number;
  /** What it is: only armour is ruled by armour kind, only a weapon by weapon kind. */
  kind?: ItemKind;
  /**
   * A weapon's `StrReq`, which only makes it heavy (`weaponHeavy`), and its
   * `WeaponType` code.
   */
  weapon?: { strength?: number; kind?: number };
  /** Armour's `ArmourType` code. */
  armour?: { kind?: number };
  /** The realm's `Abil-n` pairs: `ClassOk` and the alignment gates are read from them. */
  abilities?: ReadonlyArray<readonly [number, number]>;
}

/**
 * Why the realm says this character may not put a thing on.
 *
 * A closed union, because the reason is shown to somebody who then has to do
 * something about it: `level` is *wait*, `class` and `race` are *give it to
 * somebody else*. A single boolean would have collapsed them into "no", which
 * is the answer the server already gives for free. Strength is not here: the
 * server equips a weapon whatever its `StrReq` (`weaponHeavy`).
 */
export type EquipBlock =
  | { kind: 'alignment'; has: Alignment }
  | { kind: 'class'; allowed: readonly number[] }
  | { kind: 'race'; allowed: readonly number[] }
  | { kind: 'level'; needs: number; has: number }
  | { kind: 'maxLevel'; most: number; has: number }
  | { kind: 'antiMagic' }
  | { kind: 'armour'; heaviest: number; is: number }
  | { kind: 'weapon'; is: number };

/**
 * What the character is, as the checks below need it.
 *
 * Ids rather than the words the stat sheet prints, because the realm states
 * its restrictions as row ids and the *resolution* from a word to an id needs
 * the realm's own tables — which live in main. Doing it at the edge keeps this
 * function pure and keeps one spelling of `Half-Ogre` from deciding whether a
 * character can wear a helm.
 *
 * **Every field is nullable and null means unknown, never zero.** Race, class
 * and level are all null until a stat sheet has printed once, and a client that
 * read those as "level 0, no class" would grey out the entire pack of a
 * character that had merely not typed `st` yet.
 */
export interface Wearer {
  classId: number | null;
  raceId: number | null;
  level: number | null;
  strength: number | null;
  /** The roster's word for this character (`ownAlignment`); the sheet prints none. */
  alignment: Alignment | null;
  /** The class row's `WeaponType` and `ArmourType` codes (format 48). */
  weaponType: number | null;
  armourType: number | null;
  /**
   * The class row carries `AntiMagic` (a Witchunter): the server refuses it
   * anything with `Magical` above zero (`ItemType.CanPlayerUseItem`). Null
   * where the class is unread.
   */
  antiMagic: boolean | null;
  /**
   * The realm's class and race tables as `{ id: name }`, so a refusal can be
   * read.
   *
   * *You may not wear this* is the answer the server already gives for free;
   * the whole reason to say it here is to say **why**, and `#4` under a
   * heading is the half-read this project has already written down once, for
   * `ClassOk`. Fifteen classes and thirteen races is a table small enough to
   * send with the answer rather than fetch beside it.
   *
   * Empty on a realm converted before v10, which names no classes at all —
   * and an empty table is why `blockReason` still has to answer without one.
   */
  classNames: Record<number, string>;
  raceNames: Record<number, string>;
}

/**
 * A character nothing is known about yet.
 *
 * The state every session starts in and returns to on a disconnect, and the
 * one every check below passes: null is unknown, and unknown never refuses.
 */
export const UNKNOWN_WEARER: Wearer = {
  classId: null,
  raceId: null,
  level: null,
  strength: null,
  alignment: null,
  weaponType: null,
  armourType: null,
  antiMagic: null,
  classNames: {},
  raceNames: {}
};

/** `GMUDAbilityType.ClassOK`: a class the item is allowed to beside its `ClassRest` list. */
const CLASS_OK = 59;

/** The classes an item names as allowed it: its `ClassRest` list and its `ClassOk` pairs. */
export function classesAllowed(item: Pick<EquipRestrictions, 'classes' | 'abilities'>): number[] {
  const classOk = abilityValues(item.abilities, CLASS_OK);
  return [...(item.classes ?? []), ...classOk];
}

/**
 * The classes a card lists as the only ones that may use an item, each once:
 * the list `equipBlock` refuses on. Empty where the item has no `ClassRest`
 * list, since `ClassOk` alone refuses nobody.
 */
export function classesListed(item: Pick<EquipRestrictions, 'classes' | 'abilities'>): number[] {
  return (item.classes ?? []).length === 0 ? [] : [...new Set(classesAllowed(item))];
}

/**
 * The item gates on evil points, `ItemType.CanPlayerUseItem` (`ItemType.cs:280`):
 * each refuses the points it names. `Good` and `Evil` take their threshold from
 * the row's value where it states one (`golden braided belt` `Good -51`,
 * `hellblade` `Evil 250`), the most extreme value winning as the server's loop
 * has it; `-50` and `40` otherwise.
 */
const ALIGNMENT_GATES: Readonly<
  Record<number, (values: readonly number[]) => (word: Alignment) => boolean>
> = {
  // Good: refused above the threshold.
  97: (values) => {
    const most = Math.min(0, ...values.filter((value) => value !== 0));
    const threshold = most === 0 ? -50 : most;
    return (word) => bandWithin(word, undefined, threshold) === false;
  },
  // Evil: refused below the threshold.
  98: (values) => {
    const most = Math.max(0, ...values.filter((value) => value !== 0));
    const threshold = most === 0 ? 40 : most;
    return (word) => bandWithin(word, threshold) === false;
  },
  // NotGood, NotEvil, Neutral, NotNeutral.
  110: () => (word) => bandWithin(word, -50) === false,
  111: () => (word) => bandWithin(word, undefined, 40) === false,
  112: () => (word) => bandWithin(word, -50, 40) === false,
  113: () => (word) => bandWithin(word, -50, 40) === true
};

/** Whether any row is an alignment gate `alignmentRefuses` reads. */
export function alignmentGated(abilities: ReadonlyArray<readonly [number, number]>): boolean {
  return abilities.some(([id]) => ALIGNMENT_GATES[id] !== undefined);
}

/** Which kind of gate on who may use a thing an ability row is, or null for an effect. */
export function useGateOf(id: number): 'level' | 'maxLevel' | 'alignment' | null {
  if (id === MIN_LEVEL_ABILITY) return 'level';
  if (id === MAX_LEVEL_ABILITY) return 'maxLevel';
  return ALIGNMENT_GATES[id] === undefined ? null : 'alignment';
}

/**
 * Whether an alignment gate on the item refuses every character of this word.
 *
 * The word is a band of points, so a gate refuses only where it refuses the
 * whole band (`bandWithin`); a band a threshold runs through is unknown, and
 * unknown never refuses. A spell's gates are the same rows (`learning.ts`).
 */
export function alignmentRefuses(
  abilities: ReadonlyArray<readonly [number, number]>,
  alignment: Alignment
): boolean {
  const values = new Map<number, number[]>();
  for (const [id, value] of abilities) {
    if (ALIGNMENT_GATES[id] === undefined) continue;
    values.set(id, [...(values.get(id) ?? []), value]);
  }
  return [...values].some(([id, stated]) => ALIGNMENT_GATES[id]!(stated)(alignment));
}

/**
 * Whether a class's `WeaponType` rules out a weapon's (`ItemType.cs:440`):
 * 4 takes one-handed weapons, 7 blunt ones, 9 none the item does not name the
 * class for, and 8 anything. A code the switch does not name rules out nothing.
 */
function weaponRuledOut(classWeapon: number, weaponKind: number): boolean {
  const held = WEAPON_CLASS[weaponKind];
  if (held === undefined) return false;
  switch (classWeapon) {
    case 4:
      return held.hands === 2;
    case 7:
      return held.damage === 'sharp';
    case 9:
      return true;
    default:
      return false;
  }
}

/** Whether a list names this id: null where the id is unknown and the list names somebody. */
function names(list: readonly number[], id: number | null): boolean | null {
  if (list.length === 0) return false;
  return id === null ? null : list.includes(id);
}

/** One ability's values summed, as the server reads a row (`ItemType.CanPlayerUseItem`). */
function sumOf(abilities: ReadonlyArray<readonly [number, number]>, id: number): number {
  return abilityValues(abilities, id).reduce((total, value) => total + value, 0);
}

/** `Magical` summing above zero: what a class with `AntiMagic` may not use (`ItemType.cs:260`). */
export function isMagical(abilities: ReadonlyArray<readonly [number, number]>): boolean {
  return sumOf(abilities, MAGICAL_ABILITY) > 0;
}

/**
 * The highest level the thing may be used at, or null where the row has no
 * `MaxLevel`. The server refuses whenever the sum is under the level, so a
 * stated 0 refuses everybody (`ItemType.cs:274`).
 */
export function maxLevelOf(abilities: ReadonlyArray<readonly [number, number]>): number | null {
  return carriesAbility(abilities, MAX_LEVEL_ABILITY) ? sumOf(abilities, MAX_LEVEL_ABILITY) : null;
}

/**
 * What the realm says stops this character wearing this item — or `null`.
 *
 * The one place this question is answered, for the reason this file exists:
 * the card draws a control from it and main sends a command from it, and a
 * second copy of the rule would have the pack offering a button main refuses.
 *
 * **Unknown never refuses.** Each check is skipped when either half is absent:
 * a character whose class the client has not read yet, or an item the realm
 * does not carry, is *not* ruled out. That is this project's standing rule
 * applied to a control — an unknown that greyed a row out would hide a wearable
 * item behind a reason the client cannot state, and the player would have no
 * way to discover the client was simply guessing. The server remains the
 * authority; this only declines to spend a command on a refusal the realm has
 * already written down.
 *
 * The order is the order the reasons are worth reading: who you are before
 * what you have reached, because a class restriction never changes and a level
 * does. Only the first is reported — a list of four reasons is not more useful
 * than the one that will still be true tomorrow.
 */
export function equipBlock(item: EquipRestrictions, wearer: Wearer): EquipBlock | null {
  /*
   * The server's own order: an alignment gate refuses before anything names
   * the class or race, whatever they allow.
   */
  const abilities = item.abilities ?? [];
  if (wearer.alignment !== null && alignmentRefuses(abilities, wearer.alignment)) {
    return { kind: 'alignment', has: wearer.alignment };
  }
  /*
   * The server's other two ability gates, read in the same loop: `Magical`
   * against a class with `AntiMagic`, and `MaxLevel`. Census in todo 146:
   * 954 of Paradigm's rows are `Magical`, one MajorMUD row has `MaxLevel`.
   */
  if (wearer.antiMagic === true && isMagical(abilities)) return { kind: 'antiMagic' };
  const most = maxLevelOf(abilities);
  if (most !== null && wearer.level !== null && wearer.level > most) {
    return { kind: 'maxLevel', most, has: wearer.level };
  }

  /*
   * An allow-list, not a deny-list. Measured 2026-08-31 against
   * `gmud20230902`: `golden battleaxe` names `Warrior` and nothing else, and
   * `silver holy amulet` names the four holy classes — which is why a Mystic
   * wearing it earned `You may not wear that item!`. Read the other way round
   * this would refuse every item to everyone but the classes named. `ClassOk`
   * pairs extend the list (`knife` names the Mage and the Mystic that way).
   */
  const classes = item.classes ?? [];
  const classNamed = names(classesAllowed(item), wearer.classId);
  if (classes.length > 0 && classNamed === false) {
    return { kind: 'class', allowed: classes };
  }

  const races = item.races ?? [];
  const raceNamed = names(races, wearer.raceId);
  if (races.length > 0 && raceNamed === false) {
    return { kind: 'race', allowed: races };
  }

  if (item.minLevel !== undefined && wearer.level !== null && wearer.level < item.minLevel) {
    return { kind: 'level', needs: item.minLevel, has: wearer.level };
  }

  /*
   * The class's own limits, which an item naming the class (or, for armour, the
   * race) lifts. Only when neither half could have named it: an unknown class
   * may be the one the item names.
   */
  const armourKind = item.armour?.kind;
  if (
    item.kind === 'armour' &&
    armourKind !== undefined &&
    armourKind > 0 &&
    wearer.armourType !== null &&
    armourKind > wearer.armourType &&
    classNamed === false &&
    raceNamed === false
  ) {
    return { kind: 'armour', heaviest: wearer.armourType, is: armourKind };
  }
  const weaponKind = item.weapon?.kind;
  if (
    item.kind === 'weapon' &&
    weaponKind !== undefined &&
    wearer.weaponType !== null &&
    classNamed === false &&
    weaponRuledOut(wearer.weaponType, weaponKind)
  ) {
    return { kind: 'weapon', is: weaponKind };
  }

  return null;
}

/**
 * A weapon that asks for more strength than the character has: it goes on,
 * and the server says `This weapon feels heavy in your hands.` In GreaterMUD's
 * `EquipCommand.cs:147` `RequiredStrength` decides only that line;
 * `CanPlayerUseItem` never reads strength. The cost is in the fight (slower
 * swings, less accuracy), which `prowess.ts` already reckons, so this is a
 * note beside a usable weapon and never an `EquipBlock`. Null when either
 * half is unknown.
 */
export function weaponHeavy(
  item: EquipRestrictions,
  wearer: Pick<Wearer, 'strength'>
): { needs: number; has: number } | null {
  const needs = item.weapon?.strength;
  if (needs === undefined || needs <= 0 || wearer.strength === null) return null;
  return wearer.strength < needs ? { needs, has: wearer.strength } : null;
}

/**
 * Whether the realm gives this thing a slot at all.
 *
 * A glass jug has `Worn` 0 and is not kit — there is nothing to put it on, and
 * a control offering to try is one that can only ever earn a refusal. Distinct
 * from `equipBlock` on purpose: *not wearable by anyone* and *not wearable by
 * you* are two different sentences, and the card draws them differently —
 * nothing at all for the first, a struck-through glyph with a reason for the
 * second.
 */
export function isWearable(item: EquipRestrictions | undefined): item is EquipRestrictions {
  return item?.slot !== undefined;
}

/**
 * The refusal in words, from the realm's tables where it can name them.
 *
 * *You may not wear this* is the answer the server already gives for free;
 * the whole reason to say it here is to say **why**, and `#4` under a heading
 * is a half-read. A class or race the table cannot name falls back to the
 * unnamed sentence rather than printing an id.
 */
export function blockReason(
  blocked: EquipBlock,
  classNames: Record<number, string>,
  raceNames: Record<number, string>,
  t: UiLookup
): string {
  switch (blocked.kind) {
    case 'alignment':
      return t('cards.inventory.blocked.byAlignment', { alignment: blocked.has });
    case 'class': {
      const named = blocked.allowed
        .map((id) => classNames[id])
        .filter((name) => name !== undefined);
      return named.length === blocked.allowed.length && named.length > 0
        ? t('cards.inventory.blocked.byClass', { classList: named.join(', ') })
        : t('cards.inventory.blocked.byClassUnnamed');
    }
    case 'race': {
      const named = blocked.allowed.map((id) => raceNames[id]).filter((name) => name !== undefined);
      return named.length === blocked.allowed.length && named.length > 0
        ? t('cards.inventory.blocked.byRace', { raceList: named.join(', ') })
        : t('cards.inventory.blocked.byRaceUnnamed');
    }
    case 'level':
      return t('cards.inventory.blocked.byLevel', { needed: blocked.needs, have: blocked.has });
    case 'maxLevel':
      return t('cards.inventory.blocked.byMaxLevel', { most: blocked.most, have: blocked.has });
    case 'antiMagic':
      return t('cards.inventory.blocked.byAntiMagic');
    case 'armour':
      return t('cards.inventory.blocked.byArmour', {
        heaviest: ARMOUR_TYPE[blocked.heaviest] ?? String(blocked.heaviest),
        material: ARMOUR_TYPE[blocked.is] ?? String(blocked.is)
      });
    case 'weapon':
      return t('cards.inventory.blocked.byWeapon', {
        weaponType: WEAPON_TYPE[blocked.is] ?? String(blocked.is)
      });
  }
}

/**
 * What a control beside a carried item is, decided once for the pack card
 * and the console's rewritten listing alike.
 *
 * `worn` comes off: **before every other test**, since an item the character
 * is demonstrably wearing can come off whatever the realm file says (a lit
 * torch has no `Worn` slot at all). `none` is a thing that is not kit — a
 * glass jug — for which a control could only ever earn a refusal. `blocked`
 * is kit this character may not put on, with the reason; `wearable` is the
 * rest, an unknown realm row included, because unknown never refuses.
 */
export interface EquipVerdict {
  state: 'worn' | 'wearable' | 'blocked' | 'none';
  /** The tooltip: what pressing does, or why nothing can be pressed. */
  label: string;
  /** The realm's own verbs in the order they go, or none where there is nothing to send. */
  commands: readonly string[];
}

/** What the realm says of a carried item, or of one of its name's rows, that `equipBlock` reads. */
export function restrictionsOf(item: ItemUseRules): EquipRestrictions {
  return {
    ...(item.realmSlot === undefined ? {} : { slot: item.realmSlot }),
    ...(item.classes === undefined ? {} : { classes: item.classes }),
    ...(item.races === undefined ? {} : { races: item.races }),
    ...(item.minLevel === undefined ? {} : { minLevel: item.minLevel }),
    ...(item.kind === undefined ? {} : { kind: item.kind }),
    ...(item.weapon === undefined ? {} : { weapon: item.weapon }),
    ...(item.armour === undefined ? {} : { armour: item.armour }),
    ...(item.abilities === undefined ? {} : { abilities: item.abilities })
  };
}

/** `items` is the pack the item is in, for what the other hand holds (`equipOnePlan`). */
export function equipVerdict(
  item: ItemEntity,
  wearer: Wearer,
  t: UiLookup,
  items: readonly CarriedItem[] = []
): EquipVerdict {
  if (item.equipped) {
    return {
      state: 'worn',
      label: t('cards.inventory.removeTooltip', { item: item.name }),
      commands: [unequip(item.name)]
    };
  }
  const realm = restrictionsOf(item);
  // A realm row with no slot is not kit; a row the realm lacks keeps its
  // control, which is the refuse-rather-than-guess rule pointing the other way.
  if (item.id !== undefined && !isWearable(realm))
    return { state: 'none', label: '', commands: [] };
  const blocked = equipBlock(realm, wearer);
  if (blocked !== null) {
    return {
      state: 'blocked',
      label: blockReason(blocked, wearer.classNames, wearer.raceNames, t),
      commands: []
    };
  }
  const heavy = weaponHeavy(realm, wearer);
  return {
    state: 'wearable',
    label:
      heavy === null
        ? t('cards.inventory.equipTooltip', { item: item.name })
        : t('cards.inventory.equipHeavyTooltip', {
            item: item.name,
            needed: heavy.needs,
            have: heavy.has
          }),
    commands: equipOnePlan(item.name, items).commands
  };
}

/* ------------------------------------------------- the equipment manager */

/**
 * When a set applies. Ordered **least specific first**, because the array's
 * order is the precedence and `GEAR_WHENS.indexOf` is what ranks two sets that
 * both match.
 *
 * `default` is the kit itself (the user, 2026-12-15): what is worn while
 * fighting and whenever nothing else applies, laid under every other set and
 * never chosen as one. `moving` is a walk or a lap under way with no fight and
 * no rest, `backstab` is between fights when the next one opens with a
 * backstab (MegaMUD's `BsWeapon`), `resting-hp` and `resting-mana` are a rest
 * wanted or under way for that vital with no step about to go (MegaMUD's
 * `PreRestCmd`, todo 60), meditation being a rest for mana, and `fighting` is
 * a fight with the one monster the set names. Resting outranks backstab,
 * because the walker's `beforeStep` puts the backstab set on before the next
 * step anyway. A `wear` stands a resting character up
 * (`EquipCommand.cs:135,143`), so a resting set goes on before the `rest`; a
 * wear leaves meditation alone (orohost wire, 2026-11-05), so the mana set
 * goes on once the character is meditating.
 */
export const GEAR_WHENS = [
  'default',
  'moving',
  'backstab',
  'resting-hp',
  'resting-mana',
  'fighting'
] as const;

export type GearWhen = (typeof GEAR_WHENS)[number];

/** Which vital a rest is for. Health first where both are short (`Recovery.restFor`). */
export type RestFor = 'hp' | 'mana';

/**
 * What a rest is dressed for (`Recovery.dressFor`). `mana-first` is a rest for
 * health spent in `med` until mana is back (Meditate Before Resting).
 */
export type DressFor = RestFor | 'mana-first';

/**
 * One kit, or part of one — `automation.gear.sets`.
 *
 * **Partial on purpose.** A set names only the slots it cares about, so
 * *Moving* is one line about boots rather than a second copy of everything the
 * character owns; what it does not name stays as worn, and what it replaces
 * goes back on when it no longer applies.
 */
export interface GearSet {
  /** What the player calls it. Shown, never sent. */
  name: string;
  /** When it applies. See `GEAR_WHENS`. */
  when: GearWhen;
  /**
   * The monster a `fighting` set is for, keyed as the wire spells it: a lap
   * fought in the default kit and one boss that wants the magic weapon
   * (todo 00). A fighting set without one is not kept (`normalizeGear`);
   * blank and ignored on every other set.
   */
  mob: string;
  /** The items to have on, as the pack lists them. */
  wear: string[];
}

/** What the client knows about the character's situation, for choosing a set. */
export interface GearSituation {
  /** A route or a lap is under way. */
  moving: boolean;
  /**
   * The vital a rest `Recovery` would ask for is for, where the client may
   * sit the character down and no step is about to go, meditation being a
   * rest for mana. A walk held for health is one. Null is no rest, or one
   * `Recovery` would not ask for.
   */
  resting: RestFor | null;
  /** `fightIsRunning`, held through the `*Combat Off*` a `wear` causes (`EquipmentManager.fightOn`). */
  fighting: boolean;
  /** The next fight opens with a backstab (`AutoCombat.opensWithBackstab`). */
  backstab: boolean;
  /** The monster being fought, or the one fought last while it is still here; else null. */
  target: string | null;
}

/**
 * Which set applies now over the default kit, or null for the default kit.
 *
 * The user's order (2026-12-15): moving, then resting for mana, then for
 * health, then the default kit, which is also the fighting kit. A lap is under
 * way through its fights and rests, so moving is only the walking between
 * them. A set naming the monster being fought is the one exception to the
 * default kit in a fight. A backstab set applies only while nothing is
 * swinging, so the default kit takes over once the backstab has opened the
 * fight. Two sets for the same situation: the first written wins.
 */
export function overlayFor(sets: readonly GearSet[], now: GearSituation): GearSet | null {
  const matches = (set: GearSet): boolean => {
    switch (set.when) {
      case 'default':
        return false;
      case 'moving':
        return now.moving && !now.fighting && now.resting === null;
      case 'resting-hp':
        // Over a held walk; a fight stands the character up anyway.
        return now.resting === 'hp' && !now.fighting;
      case 'resting-mana':
        return now.resting === 'mana' && !now.fighting;
      case 'backstab':
        return now.backstab && !now.fighting;
      case 'fighting':
        return now.fighting && now.target !== null && sameItem(now.target, set.mob.trim());
      default: {
        const unreachable: never = set.when;
        return unreachable;
      }
    }
  };
  const rank = (set: GearSet): number => GEAR_WHENS.indexOf(set.when);

  let best: GearSet | null = null;
  for (const set of sets) {
    if (!matches(set)) continue;
    if (best === null || rank(set) > rank(best)) best = set;
  }
  return best;
}

/** The default set: the first written, as two sets for one situation are decided. */
export function defaultSet(sets: readonly GearSet[]): GearSet | null {
  return sets.find((set) => set.when === 'default') ?? null;
}

/** The default kit's items, or none. */
export function defaultWear(sets: readonly GearSet[]): readonly string[] {
  return defaultSet(sets)?.wear ?? [];
}

/** Every item the written sets name, whichever set and situation. */
export function setItems(sets: readonly GearSet[]): string[] {
  return sets.flatMap((set) => set.wear);
}

/**
 * The armour the room calls for (`wear`) and what it replaced, to go back on
 * where the room calls for none (`putBack`), slot → item, slots lowercased as
 * `kitFor` keys them (todo 69, `PlaceGear`).
 */
export interface PlaceLayer {
  wear: ReadonlyMap<string, string>;
  putBack: ReadonlyMap<string, string>;
  /** Who deals what `wear` resists, for the notice. */
  against: readonly PlaceSource[];
  /** Slots kept as they are though a carried item would have saved enough, for the notice. */
  kept: readonly PlaceKept[];
  /**
   * What stops the room's own spell (the phoenix feather in the lava tubes) or
   * a timed passage (the gnomish fish-helm under water), slot → item: no set
   * takes it off until the character is out. Absent is none.
   */
  held?: ReadonlyMap<string, string>;
  /** The room's spell `held` stops, for the notice; null where it is a passage's. */
  heldAgainst?: string | null;
}

/** A resisting item left in the pack: what is kept on, and what the swap would give up (null: the class is unread). */
export interface PlaceKept {
  item: string;
  worn: string;
  lost: readonly TradePart[] | null;
  against: readonly PlaceSource[];
}

/** Who deals a place's damage: the room's own spell, or a monster standing in the room. */
export type PlaceSource = { kind: 'room'; spell: string } | { kind: 'mob'; name: string };

/** What a layer asks for, as one string: whether the place's ask changed. */
export function placeKey(layer: PlaceLayer): string {
  const kept = layer.kept.map((each) => each.item).join(',');
  return `${[...layer.wear.values()].join(',')}|${[...layer.putBack.values()].join(',')}|${kept}`;
}

/** No armour called for: the layer with the place switched off. */
export const NO_PLACE: PlaceLayer = { wear: new Map(), putBack: new Map(), against: [], kept: [] };

/**
 * The kit the character should be in: `base`, what the sets took off
 * (`displacedBy`), under the default set (`defaultWear`), overlaid by
 * whichever set applies, as slot → item. The default set names the kit
 * outright, so a slot it fills never waits for what was worn there before.
 *
 * `slotOf` is the realm's answer for a name (`WorldItem.slot`), because a set
 * is written before anything is worn and the slot is what says which of the
 * base's items this one *replaces*. An item the realm cannot place is carried
 * through under its own name as its own key: it is still something the player
 * asked to have on, and refusing to wear it because the client could not file
 * it would be the client overruling them about their own pack.
 *
 * An overlay that puts a two-handed weapon in hand and names no off-hand
 * frees the off-hand the base names (todo 76): the server will not hold both,
 * and `swapPlan` takes the off-hand off only when the kit does not ask for it.
 */
export function kitFor(
  sets: readonly GearSet[],
  now: GearSituation,
  slotOf: (name: string) => string | null,
  place: PlaceLayer = NO_PLACE,
  handsOf: HandsOf = () => null,
  base: readonly string[] = []
): Map<string, string> {
  const kit = new Map<string, string>();
  // The places holding what was worn before, not yet claimed by a set.
  const own = new Set<string>();
  const lay = (wear: readonly string[], owned = false): Set<string> => {
    const laid = new Set<string>();
    for (const name of wear) {
      const item = name.trim();
      if (item.length === 0) continue;
      const named = slotOf(item);
      const slot = (named === null ? `item:${item}` : (slotNameOf(named) ?? named)).toLowerCase();
      const places = Array.from({ length: placesOf(slot) }, (_, place) => placeIn(slot, place));
      /*
       * A ring already in the kit keeps its finger, so an overlay naming the
       * base's second ring leaves the first on, and a ring named twice is one
       * ring: the server refuses a second copy of a worn item.
       */
      const kept = places.find((key) => sameItem(kit.get(key) ?? '', item));
      if (kept !== undefined) {
        laid.add(kept);
        if (!owned) own.delete(kept);
        continue;
      }
      /*
       * The next place this set has not filled, one a lower set holds first;
       * a third ring goes over the last. Cretin's resting set's silver
       * bracelet had gone over the ivory bracelet he wears in no set and left
       * the default set's witchwood on (2026-12-16).
       */
      const open = places.filter((place) => !laid.has(place));
      const key =
        open.find((place) => kit.has(place) && !own.has(place)) ??
        open[0] ??
        places[places.length - 1] ??
        slot;
      kit.set(key, item);
      laid.add(key);
      if (owned) own.add(key);
      else own.delete(key);
    }
    return laid;
  };
  // What the place's armour replaced goes back under the base, so a set the
  // player wrote for that slot wins; the place's own armour goes over the
  // default set, or no slot the default names would ever take it.
  for (const [slot, item] of place.putBack) {
    kit.set(slot, item);
    own.add(slot);
  }
  lay(base, true);
  lay(defaultWear(sets));
  for (const [slot, item] of place.wear) {
    kit.set(slot, item);
    own.delete(slot);
  }
  const overlay = overlayFor(sets, now);
  // A backstab set holds the weapon for the opening blow, so it is laid over
  // the moving set and the walking boots stay on.
  if (overlay?.when === 'backstab') {
    lay(overlayFor(sets, { ...now, backstab: false })?.wear ?? []);
  }
  const laid = lay(overlay?.wear ?? []);
  const held = laid.has(WEAPON_KEY) ? kit.get(WEAPON_KEY) : undefined;
  if (held !== undefined && handsOf(held) === 2 && !laid.has(OFF_HAND_KEY)) {
    kit.delete(OFF_HAND_KEY);
  }
  for (const [slot, item] of place.held ?? []) {
    // A ring a set already has on the other finger stays there, and the first keeps its own.
    const on = Array.from({ length: placesOf(slot) }, (_, each) => kit.get(placeIn(slot, each)));
    if (!on.some((name) => sameItem(name ?? '', item))) kit.set(slot, item);
  }
  return kit;
}

/** The weapon hand's key in a kit, as `kitFor` files a slot. */
export const WEAPON_KEY = WEAPON_HAND.toLowerCase();

/** The off-hand's kit key. */
export const OFF_HAND_KEY = OFF_HAND.toLowerCase();

/** A kit's key for one place of a slot: the slot itself, then `finger/2`. */
function placeIn(slot: string, place: number): string {
  return place === 0 ? slot : `${slot}/${place + 1}`;
}

/** The slot a kit key files under, whichever of its places. */
function slotOfKey(key: string): string {
  return key.split('/')[0] ?? key;
}

/**
 * What the sets applying now take off: every worn item in a slot they fill
 * that they do not name, with the off-hand under a two-handed weapon.
 *
 * Both rings are listed when a set fills one finger; the kit keeps whichever
 * the set's ring does not go over.
 */
export function displacedBy(
  sets: readonly GearSet[],
  now: GearSituation,
  items: readonly CarriedItem[],
  slotOf: (name: string) => string | null,
  handsOf: HandsOf = () => null
): TakenOff[] {
  // The default set is the kit itself: what it replaces is never owed back.
  const overlays = sets.filter((set) => set.when !== 'default');
  const kit = kitFor(overlays, now, slotOf, NO_PLACE, handsOf);
  const slots = new Set([...kit.keys()].map(slotOfKey));
  const held = kit.get(WEAPON_KEY);
  if (held !== undefined && handsOf(held) === 2) slots.add(OFF_HAND_KEY);
  const named = [...kit.values()];
  return items.flatMap((item): TakenOff[] => {
    if (!item.equipped || item.slot === null) return [];
    const slot = (slotNameOf(item.slot) ?? item.slot).toLowerCase();
    if (!slots.has(slot) || named.some((name) => sameItem(name, item.name))) return [];
    return [{ slot, item: item.name }];
  });
}

/** An item a set took off, or is about to, and the slot it was worn in. */
export interface TakenOff {
  slot: string;
  item: string;
}

/**
 * What goes back on when no set fills its slot: what was worn before a set
 * went on, for a slot the default set does not name.
 *
 * `before` is the answer so far. An item stays until it is seen worn again
 * with nothing taking it off, or the pack no longer lists it; one a sent
 * command is about to take off (`leaving`, `comingOff`) still counts as taken
 * off. What the sets take off now joins, except in a slot whose own item is
 * still waiting to go back: a second set over the same slot replaces the first
 * set's item, and that item was never the character's own.
 */
export function wornBefore(
  before: readonly TakenOff[],
  items: readonly CarriedItem[],
  displaced: readonly TakenOff[],
  leaving: readonly string[] = []
): TakenOff[] {
  const worn = (name: string): boolean => wornNamed(items, name);
  const taken = (name: string): boolean =>
    displaced.some((each) => sameItem(each.item, name)) ||
    leaving.some((each) => sameItem(each, name));
  const kept = before.filter(
    (each) =>
      items.some((item) => sameItem(item.name, each.item)) && (!worn(each.item) || taken(each.item))
  );
  const waiting = new Set(kept.filter((each) => !worn(each.item)).map((each) => each.slot));
  const fresh = displaced.filter(
    (each) => !waiting.has(each.slot) && !kept.some((held) => sameItem(held.item, each.item))
  );
  return [...kept, ...fresh];
}

/**
 * What to send to get into a kit, in the order it has to be sent.
 *
 * The weapon hand goes first with the off-hand item off ahead of a two-hander,
 * then everything else in the kit's own order (`handsOrder`). Of a kit naming a
 * two-hander and an off-hand item, whichever is on stays on (a shield the room
 * holds on, a two-hander the server might refuse) and the other is listed in
 * `clashes`; with neither on, the two-hander goes on.
 *
 * An item the pack does not hold is reported rather than asked for, as
 * `restorePlan` reports it: the difference between *put it on* and *it is
 * gone* is the thing worth knowing. An item already worn anywhere is left
 * alone — `wear` at something already on earns a refusal out of the budget a
 * fight is fought with.
 *
 * `ofSets` is every item the written sets name (`setItems`), so full wrists or
 * fingers give up a set's item before one the player wears in no set (`roomFor`).
 */
export function swapPlan(
  kit: ReadonlyMap<string, string>,
  items: readonly CarriedItem[],
  max: number,
  handsOf: HandsOf,
  ofSets: readonly string[] = [],
  gives: HandsGive = 'off-hand'
): GearPlan {
  const missing: string[] = [];
  const wanted: Array<{ slot: string; item: string }> = [];

  for (const [slot, name] of kit) {
    const held = items.filter((item) => sameItem(item.name, name));
    if (held.length === 0) {
      missing.push(name);
      continue;
    }
    if (held.some((item) => item.equipped)) continue;
    wanted.push({ slot, item: name });
  }

  const room = roomFor(kit, items, ofSets);
  const rows = wanted.map((row) => ({ ...row, slot: slotOfKey(row.slot) }));
  const may = gives === 'off-hand' && kit.has(OFF_HAND_KEY) ? 'none' : gives;
  const { steps, clashes } = handsOrder(rows, items, handsOf, may);
  const commands = steps.flatMap(({ row, off }) => [
    ...takenOff(off),
    ...wearInto(room, row.slot, row.item)
  ]);
  return capped(commands, missing, max, clashes);
}

/** One item put on, what `roomFor` says must come off for it first. */
function wearInto(room: (slot: string) => string | null, slot: string, item: string): string[] {
  const off = room(slot);
  return off === null ? [equip(item)] : [unequip(off), equip(item)];
}

/**
 * What to take off before each wear into a slot of two places, asked once per
 * wear. With both rings on, `wear` replaces the first place whatever is there
 * (`EquipCommand.Execute`), which can be a ring the kit names, so the two set
 * rings would take each other off. A worn ring the kit does not name comes off
 * first; one it names never does. Of those, one another set names (`ofSets`)
 * comes off before one in no set: Cretin's silver bracelet, not his ivory one,
 * when the default set's witchwood goes back on (2026-12-16). Null where a
 * place is free, or the slot has one place and `wear` swaps it.
 */
function roomFor(
  kit: ReadonlyMap<string, string>,
  items: readonly CarriedItem[],
  ofSets: readonly string[] = []
): (slot: string) => string | null {
  const inASet = (name: string): boolean => ofSets.some((each) => sameItem(each, name));
  const free = new Map<string, number>();
  const spare = new Map<string, string[]>();
  return (slot) => {
    const places = placesOf(slot);
    if (places < 2) return null;
    if (!free.has(slot)) {
      const named = [...kit].filter(([key]) => slotOfKey(key) === slot).map(([, item]) => item);
      const worn = wornAllIn(items, slot);
      free.set(slot, places - worn.length);
      const unnamed = worn
        .filter((item) => !named.some((name) => sameItem(item.name, name)))
        .map((item) => item.name);
      spare.set(slot, [
        ...unnamed.filter((name) => inASet(name)),
        ...unnamed.filter((name) => !inASet(name))
      ]);
    }
    const left = free.get(slot) ?? 0;
    if (left > 0) {
      free.set(slot, left - 1);
      return null;
    }
    return spare.get(slot)?.shift() ?? null;
  };
}

/** A bought item to put on: what it must replace where its kind is full, and its hands. */
export interface WearWanted {
  name: string;
  /**
   * The weakest worn, where the item is one of several places of a kind and
   * every one is worn: the server puts it on the first place whatever is
   * there (`EquipCommand.Execute`), so the weakest comes off first. Null where
   * a place is free or the kind has one place, as `wear` then swaps it.
   */
  replaces: string | null;
  hands: 1 | 2 | null;
}

/**
 * Bought items put on: a full kind's weakest off first, the hands in the
 * server's order (`handsOrder`), an item the pack does not hold or already
 * wears left alone.
 */
export function wearPlan(wanted: readonly WearWanted[], items: readonly CarriedItem[]): GearPlan {
  const rows = wanted
    .filter((want) => {
      const held = items.filter((item) => sameItem(item.name, want.name));
      return held.length > 0 && !held.some((item) => item.equipped);
    })
    // Only a weapon has hands.
    .map((want) => ({
      ...want,
      ...(want.hands === null ? rowFor(want.name, items) : { slot: WEAPON_HAND, item: want.name })
    }));
  const inPack = packHandsOf(items);
  const handsOf: HandsOf = (name) =>
    rows.find((row) => sameItem(row.item, name))?.hands ?? inPack(name);
  const { steps, clashes } = handsOrder(rows, items, handsOf, 'off-hand');
  const commands = steps.flatMap(({ row, off }) => [
    ...takenOff(row.replaces),
    ...takenOff(off),
    equip(row.item)
  ]);
  return { ...NO_GEAR_PLAN, commands, clashes };
}

/**
 * The off-round invocation, whole: `use <item> <target>` with the item in hand
 * and the kit put back afterwards (todo 00, case 2).
 *
 * **The item has to be equipped and that is the server's rule, not a
 * courtesy**: `UseCommand` answers a weapon that is not worn with *You do not
 * have <item> equipped.* (`UseCommand.cs`), and it is what makes this a dance
 * rather than one command. The target is split off the item name by the server
 * itself — `GetPossibleItemStacks` grows the item name word by word and hands
 * back the remainder (`ItemContainer.cs:277`) — so `use nexus spear big
 * sandworm` reaches the right pair with nothing for this client to escape.
 *
 * A null target is `use <item>` on the character itself: a bless weapon
 * carried in the pack, wielded for the cast and put away again (todo 42).
 *
 * Returns the commands in order and nothing else: the caller decides whether
 * the round can afford them, because only the caller knows what else is
 * queued.
 */
export function offRoundPlan(
  item: string,
  target: string | null,
  items: readonly CarriedItem[],
  handsOf: HandsOf
): string[] {
  return offRoundSteps(item, target, items, handsOf)?.commands ?? [];
}

/** `offRoundPlan` with its shape stated, for a caller that treats the steps apart. */
export interface OffRoundSteps {
  commands: string[];
  /** Where the `use` is in `commands`. */
  useAt: number;
  /** The first item put back on after the `use`, or null when nothing is. */
  putBack: string | null;
  /** Every item the plan takes off, or could take off, which is worn again once it ends. */
  kept: string[];
}

/** The realm's rows for item names, as much of `WorldGraph.itemsNamed` as a slot needs. */
export interface SlotRealm {
  itemsNamed(names: readonly string[]): Record<string, { slot?: string }>;
}

/**
 * Which slot an item goes in, or null where nothing can say.
 *
 * The pack first, the realm second. A carried item carries the realm's own
 * reading joined onto the row this character holds (`ItemEntity.realmSlot`);
 * the realm's answer for a name can hold several rows.
 */
export function gearSlotOf(
  items: readonly CarriedItem[],
  name: string,
  realm: SlotRealm | null | undefined
): string | null {
  const carried = items.find((item) => sameItem(item.name, name));
  return carried?.realmSlot ?? carried?.slot ?? realm?.itemsNamed([name])[name]?.slot ?? null;
}

/** The plan `offRoundPlan` sends, or null where there is none. */
export function offRoundSteps(
  item: string,
  target: string | null,
  items: readonly CarriedItem[],
  handsOf: HandsOf
): OffRoundSteps | null {
  const spear = items.find((each) => sameItem(each.name, item));
  if (spear === undefined || (target !== null && target.trim().length === 0)) return null;
  const use = target === null ? `use ${spear.name}` : `use ${spear.name} ${target}`;

  const inHand = heldWeapon(items);
  // Already the weapon in hand: the whole dance is one command.
  if (inHand !== undefined && sameItem(inHand.name, item))
    return { commands: [use], useAt: 0, putBack: null, kept: [] };

  const offHand = otherHandInTheWay(WEAPON_HAND, handsOf(spear.name), items, handsOf);
  const off = takenOff(offHand);
  // Back the way it was, weapon first so the hand is free for the off-hand.
  const back = [inHand?.name, offHand].flatMap((each) => each ?? []);
  // Bare-handed before: nothing replaces the two-hander, so it comes off for the off-hand item.
  const freed = takenOff(inHand === undefined && offHand !== null ? spear.name : null);
  return {
    commands: [...off, equip(spear.name), use, ...freed, ...back.map(equip)],
    useAt: off.length + 1,
    putBack: back[0] ?? null,
    kept: back
  };
}
