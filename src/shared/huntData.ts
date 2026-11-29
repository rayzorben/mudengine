/**
 * The realm data the hunting simulator reads, as the planner's data file holds
 * it: MMUD Explorer's tables with short field names. Explorer switches its
 * formulas on bGreaterMUD; here the file's `rules` says which side runs.
 */

import type { HuntVia } from './hunting';

/** One ability and its value, as Explorer's Abil-N and AbilVal-N columns pair them. */
export type HuntAbility = readonly [ability: number, value: number];

export interface HuntClass {
  readonly n: number;
  readonly name: string;
  readonly combat: number;
  /** Weapon type the class may wield. */
  readonly wt: number;
  /** Heaviest armour type the class may wear. */
  readonly at: number;
  /** Magic type, 0 for none. */
  readonly mag: number;
  readonly mlvl: number;
  readonly ab: readonly HuntAbility[];
}

export interface HuntRace {
  readonly n: number;
  readonly name: string;
  readonly ab: readonly HuntAbility[];
}

export interface HuntItem {
  readonly n: number;
  readonly name: string;
  /** Item type: 0 armour, 1 weapon. */
  readonly t: number;
  /** Where it is worn. */
  readonly w: number;
  /** Armour class and damage resistance, in tenths. */
  readonly ac: number;
  readonly dr: number;
  readonly mn: number;
  readonly mx: number;
  readonly sp: number;
  readonly acc: number;
  /** Strength the weapon asks for. */
  readonly sr: number;
  readonly enc: number;
  readonly wt: number;
  readonly at: number;
  /** How many the realm allows, 0 for no limit. */
  readonly lim: number;
  readonly ab: readonly HuntAbility[];
  /** Classes and races it is restricted to; empty for any. */
  readonly cr: readonly number[];
  readonly rr: readonly number[];
  /** Spells the wearer is not touched by. */
  readonly neg: readonly number[];
}

export interface HuntFoeAttack {
  /** 1 a blow, 2 a spell. */
  readonly t: number;
  readonly name: string;
  /** Accuracy for a blow, the spell number for a spell. */
  readonly acc: number;
  readonly pct: number;
  /** Least and most damage for a blow; success and cast level for a spell. */
  readonly min: number;
  readonly max: number;
  readonly en: number;
  /** The spell a blow carries when it lands, 0 for none. */
  readonly hs: number;
}

export interface HuntFoeBetween {
  readonly s: number;
  readonly pct: number;
  readonly lvl: number;
}

export interface HuntMonster {
  readonly n: number;
  readonly name: string;
  readonly ac: number;
  readonly dr: number;
  readonly mr: number;
  readonly exp: number;
  readonly xm: number;
  readonly hp: number;
  readonly en: number;
  readonly hpr: number;
  readonly bs: number;
  readonly fol: number;
  readonly al: number;
  readonly und: number;
  readonly lim: number;
  readonly ab: readonly HuntAbility[];
  readonly att: readonly (HuntFoeAttack | null)[];
  readonly mid: readonly (HuntFoeBetween | null)[];
  /** Added to every blow's damage and accuracy. */
  readonly bd: number;
  readonly ba: number;
}

export interface HuntSpell {
  readonly name: string;
  readonly sh: string;
  readonly mnb: number;
  readonly mxb: number;
  readonly mni: number;
  readonly mnl: number;
  readonly mxi: number;
  readonly mxl: number;
  readonly dur: number;
  readonly di: number;
  readonly dl: number;
  readonly cap: number;
  readonly req: number;
  readonly res: number;
  readonly at: number;
  readonly en: number;
  readonly ab: readonly HuntAbility[];
  readonly mana: number;
  readonly diff: number;
  readonly tg: number;
  readonly mag: number;
  readonly mlvl: number;
  /** Classes that learn it, as "(1)(5)"; "(*)" for any. */
  readonly cls: string;
  readonly lrn: number;
}

/** The kinds of ground that are one room and no lair: a room's own monster (`Rooms.NPC`), or a room timed refilling. */
export type HuntOneRoom = Exclude<HuntVia, 'lair'>;

/** The runtime list of `HuntOneRoom`, beside its type. */
export const HUNT_ONE_ROOMS: readonly HuntOneRoom[] = ['resident', 'seen'];

/** Rooms that share one list of monsters: Explorer's lair group. */
export interface HuntLair {
  /** The group's id, "map-first-last"; "npc-map-room" or "seen-map-room" for a one-room ground. */
  readonly g: string;
  /** What kind of one-room ground it is; absent for a lair group. */
  readonly via?: HuntOneRoom;
  readonly name: string;
  readonly mobs: readonly number[];
  /** Rooms in the group. */
  readonly n: number;
  /** Minutes a room takes to refill. */
  readonly delay: number;
  /** Rooms walked between two lairs: the database's figure, and the covering loop's where there is one. */
  readonly walk: number;
  readonly lw: number;
  /** Room sizes as [most monsters, rooms], and the rooms' own delays as [delay, rooms]. */
  readonly maxes: readonly (readonly [number, number])[];
  readonly delays: readonly (readonly [number, number])[];
  /** Its rooms as `map/room`, in room order, and the names most of them carry. */
  readonly rs: readonly string[];
  readonly names: readonly string[];
  /** Lair groups within six rooms as [place in `lairs`, rooms away]. */
  readonly near: readonly (readonly [number, number])[];
}

/** Whether the row is a lair group, which a loop's lap is counted over, and no one-room ground. */
export const isLairGroup = (lair: Pick<HuntLair, 'via'>): boolean => lair.via === undefined;

/** What an attack reads off the monster it is aimed at. */
export type HuntTarget = Pick<HuntMonster, 'ac' | 'dr' | 'mr' | 'bs' | 'und' | 'ab'>;

/** A target that defends against nothing, for a sheet's damage on its own. */
export const BLANK_TARGET: HuntTarget = { ac: 0, dr: 0, mr: 0, bs: 0, und: 0, ab: [] };

/** A MegaMUD loop and the lair rooms it walks, by group. */
export interface HuntLoop {
  readonly name: string;
  readonly file: string;
  readonly steps: number;
  readonly groups: Readonly<Record<string, number>>;
}

export type HuntRules = 'gmud' | 'mmud';

export interface HuntData {
  /** A file with no `rules` is a GreaterMUD one. */
  readonly rules?: HuntRules;
  readonly classes: readonly HuntClass[];
  readonly races: readonly HuntRace[];
  readonly items: readonly HuntItem[];
  readonly monsters: readonly HuntMonster[];
  readonly spells: Readonly<Record<number, HuntSpell>>;
  readonly lairs: readonly HuntLair[];
  readonly loops: readonly HuntLoop[];
}

/** Stock MajorMUD rules: Explorer's bGreaterMUD = False. */
export const isStock = (D: HuntData): boolean => D.rules === 'mmud';

export const GMUD_MAX_SWINGS = 6;
export const GMUD_HIT_MIN = 2;
export const GMUD_HIT_CAP = 100;
export const GMUD_DODGE_SOFTCAP = 55;
export const GMUD_DODGE_CAP = 98;
export const GMUD_MOB_HPREGEN_ROUNDS = 6;
export const STOCK_MAX_SWINGS = 5;
export const STOCK_HIT_MIN = 8;
export const STOCK_HIT_CAP = 99;
export const STOCK_SPELL_HIT_CAP = 98;
export const STOCK_DODGE_CAP = 95;
export const STOCK_MOB_HPREGEN_ROUNDS = 18;
export const SEC_PER_ROUND = 5;
export const SEC_PER_REST_TICK = 20;
export const SEC_PER_REGEN_TICK = 30;
/**
 * A cleared room holds monsters again its delay less this, in minutes
 * (8/713, delay 5: back in 4 minutes 30, the user, 2026-11-22). Here, beside
 * the other clocks, because `huntLair` and `huntLoop` both read it.
 */
export const REFILL_CREDIT_MINUTES = 0.5;
/** What the simulator adds before it counts on a room being full: nobody arrives on the tick. */
export const REFILL_WAIT_MINUTES = 0.25;
/** A room's delay less this is when the price counts on it: the credit, less the wait. */
export const REFILL_NET_MINUTES = REFILL_CREDIT_MINUTES - REFILL_WAIT_MINUTES;

export interface HuntIndex {
  readonly item: ReadonlyMap<number, HuntItem>;
  readonly mob: ReadonlyMap<number, HuntMonster>;
  readonly cls: ReadonlyMap<number, HuntClass>;
  readonly race: ReadonlyMap<number, HuntRace>;
}

// Kept beside the data it was built from, without writing on the data.
const indexes = new WeakMap<HuntData, HuntIndex>();

/** The data's tables by number. */
export function index(D: HuntData): HuntIndex {
  const had = indexes.get(D);
  if (had) return had;
  const ix: HuntIndex = {
    item: new Map(D.items.map((i) => [i.n, i])),
    mob: new Map(D.monsters.map((m) => [m.n, m])),
    cls: new Map(D.classes.map((c) => [c.n, c])),
    race: new Map(D.races.map((r) => [r.n, r]))
  };
  indexes.set(D, ix);
  return ix;
}

/** The value of an ability on a list, or null where the list does not carry it. */
export function abilityOf(ab: readonly HuntAbility[], a: number): number | null {
  const hit = ab.find(([x]) => x === a);
  return hit ? hit[1] : null;
}

export const hasAbility = (ab: readonly HuntAbility[], a: number): boolean =>
  ab.some(([x]) => x === a);

/** A monster's ability, or null where it has none. */
export const mobAbil = (mob: Pick<HuntMonster, 'ab'>, a: number): number | null =>
  abilityOf(mob.ab, a);

export const isEvil = (mob: Pick<HuntMonster, 'al'>): boolean =>
  mob.al === 1 || mob.al === 2 || mob.al === 5 || mob.al === 6;
