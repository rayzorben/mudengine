/**
 * The character and gear the hunting simulator prices, and the slots gear goes
 * in. A saved character comes from a form, where a field may be missing, blank
 * or a number typed as text; `readHuntCharacter` turns each into its typed
 * value once, with the coercion the planner's page applies where it reads it.
 */
import type { HuntItem } from './huntData';
import { wornCodeOf } from './items';
import { isRecord } from './values';

export const HUNT_SLOT_IDS = [
  'head',
  'ears',
  'eyes',
  'face',
  'neck',
  'back',
  'torso',
  'arms',
  'wrist1',
  'wrist2',
  'hands',
  'finger1',
  'finger2',
  'waist',
  'legs',
  'feet',
  'worn',
  'offhand',
  'weapon'
] as const;
export type HuntSlotId = (typeof HUNT_SLOT_IDS)[number];

export interface HuntSlot {
  readonly id: HuntSlotId;
  readonly label: string;
  /** The worn-on codes the slot takes; null for the weapon slot, which takes any weapon. */
  readonly worn: readonly number[] | null;
}

const slot = (id: HuntSlotId, label: string, worn: readonly number[] | null): HuntSlot => ({
  id,
  label,
  worn
});

/** In the order a sheet adds them up and a gear search walks them. */
export const SLOTS: readonly HuntSlot[] = [
  slot('head', 'Head', [2]),
  slot('ears', 'Ears', [15]),
  slot('eyes', 'Eyes', [18]),
  slot('face', 'Face', [19]),
  slot('neck', 'Neck', [8]),
  slot('back', 'Back', [7]),
  slot('torso', 'Torso', [11]),
  slot('arms', 'Arms', [6]),
  slot('wrist1', 'Wrist', [14]),
  slot('wrist2', 'Wrist', [14]),
  slot('hands', 'Hands', [3]),
  slot('finger1', 'Finger', [4]),
  slot('finger2', 'Finger', [4]),
  slot('waist', 'Waist', [10]),
  slot('legs', 'Legs', [9]),
  slot('feet', 'Feet', [5]),
  slot('worn', 'Worn', [16]),
  slot('offhand', 'Off-Hand', [12]),
  slot('weapon', 'Weapon', null)
];

/** The other wrist or finger, which may not hold the same piece. */
export const PAIRS: Readonly<Partial<Record<HuntSlotId, HuntSlotId>>> = {
  wrist1: 'wrist2',
  wrist2: 'wrist1',
  finger1: 'finger2',
  finger2: 'finger1'
};

/** Slot to item number. A slot that is absent or 0 holds nothing. */
export type HuntGear = Readonly<Partial<Record<HuntSlotId, number>>>;

export const twoHanded = (item: HuntItem | null | undefined): boolean =>
  !!item && item.t === 1 && (item.wt === 1 || item.wt === 3);

export function slotAccepts(at: HuntSlot, item: HuntItem): boolean {
  if (at.worn === null) return item.t === 1;
  return item.t === 0 && at.worn.includes(wornCodeOf(item.w));
}

/** `gear` with item `n` in a slot. A two-handed weapon empties the off-hand. */
export function wearing(
  gear: HuntGear,
  id: HuntSlotId,
  n: number,
  item: HuntItem | undefined
): HuntGear {
  const next = { ...gear, [id]: n };
  return id === 'weapon' && twoHanded(item) ? { ...next, offhand: 0 } : next;
}

/** What the server's `st a` shows past what the gear adds up to, by the sheet figure it moves. */
export const ADJ_KEYS = [
  'ac',
  'dr',
  'accy',
  'crit',
  'dodge',
  'maxDmg',
  'minDmg',
  'prev',
  'mr',
  'encMax',
  'hp',
  'hpRegenPct',
  'maxMana',
  'sc',
  'mpRegen',
  'spellDmg',
  'stealth'
] as const;
export type HuntAdjKey = (typeof ADJ_KEYS)[number];

export type HuntAlign = 'good' | 'neutral' | 'evil';

export const HUNT_SWINGS = ['attack', 'bash', 'smash', 'punch', 'kick', 'jumpkick'] as const;
export type HuntSwing = (typeof HUNT_SWINGS)[number];
export type HuntSpellMethod = `spell:${number}`;
/** One way of hurting a monster. */
export type HuntMethod = HuntSwing | HuntSpellMethod;
/** What a character is set to attack with: one method, a family of them, or whichever pays best. */
export type HuntAttackChoice = 'auto' | 'weapon' | 'spells' | HuntMethod;

export const isSpellMethod = (method: string): method is HuntSpellMethod =>
  /^spell:\d+$/.test(method);
export const spellOf = (method: HuntSpellMethod): number => Number(method.slice(6));
const isSwing = (text: string): text is HuntSwing => HUNT_SWINGS.some((swing) => swing === text);

export interface HuntStats {
  readonly str: number;
  readonly agi: number;
  readonly int: number;
  readonly wil: number;
  readonly hea: number;
  readonly chm: number;
}

/** Punch, kick and jumpkick, in that order. */
export type HuntTriple = readonly [number, number, number];

export interface HuntCharacter {
  readonly level: number;
  /** Null where the form names no class or race the data could hold. */
  readonly cls: number | null;
  readonly race: number | null;
  /** Null where the form holds none of the three. */
  readonly align: HuntAlign | null;
  readonly base: HuntStats;
  readonly hp: number;
  /** Weight carried besides what is worn. */
  readonly carried: number;
  readonly adj: Readonly<Record<HuntAdjKey, number>>;
  readonly maAdj: { readonly accy: HuntTriple; readonly min: HuntTriple; readonly max: HuntTriple };
  /** Hits healed a round whatever else happens. */
  readonly heal: number;
  /** The healing spell kept up in a fight, 0 for none. */
  readonly healSpell: number;
  /** `every`: cast each `healEvery` rounds. `needed`: cast for the hits a lair costs. */
  readonly healMode: 'every' | 'needed';
  readonly healEvery: number;
  /** Spells kept up on the character, and whether its own mana pays for them. */
  readonly buffs: readonly number[];
  readonly buffsCast: boolean;
  /** Item number and how many are owned, worn or in the pack; null where no list is kept. */
  readonly owned: readonly (readonly [item: number, count: number])[] | null;
  readonly attack: HuntAttackChoice;
  readonly backstab: boolean;
  /** Smash is learned in play, so nothing in the data shows it. */
  readonly smash: boolean;
  readonly meditate: boolean;
  /** Mana a resting tick brings; null where the sheet works it out. */
  readonly mpRest: number | null;
  /** Percent of hits to rest from and to; 0 takes the usual 75 and 90. */
  readonly restFrom: number;
  readonly restTo: number;
  /** Walk monsters from room to room and kill them together; `dragMax` of 0 takes 6. */
  readonly drag: boolean;
  readonly dragMax: number;
  /** Percent of hits to run at, 0 for never. */
  readonly fleeAt: number;
  /** Hours between deaths the character puts up with; 0 takes 10. */
  readonly deathHours: number;
  /** In a party: stands where monsters do not reach. */
  readonly backRank: boolean;
  /** In a party: damage a round and backstab damage seen in play, used in place of the sheet's; 0 for none. */
  readonly seenDmg: number;
  readonly seenBackstab: number;
}

/** What a 0 in each of these fields of a character stands for: the planner's usual. */
export const HUNT_USUAL = {
  /** Percent of hits to rest from and to. */
  restFrom: 75,
  restTo: 90,
  /** Most monsters dragged into one fight. */
  dragMax: 6,
  /** Hours between deaths a character puts up with. */
  deathHours: 10,
  /** Rounds between casts of a heal kept up. */
  healEvery: 1
} as const;

/** Number(x), with what is not a number read as 0. */
const num = (v: unknown): number => Number(v) || 0;

/** The key a value names in the spell table: a number, or text that spells a whole one. */
function spellKey(v: unknown): number | null {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v)) return Number(v);
  return null;
}

function triple(v: unknown): HuntTriple {
  const at = (i: number): number => (Array.isArray(v) ? num(v[i]) : 0);
  return [at(0), at(1), at(2)];
}

function readAttack(v: unknown): HuntAttackChoice {
  if (typeof v !== 'string') return 'auto';
  if (v === 'weapon' || v === 'spells' || isSwing(v) || isSpellMethod(v)) return v;
  // A name that is no method is tried as every method, which is what `auto` does.
  return 'auto';
}

/** The planner page saved a record of item number to count; the card sends the pairs this type holds. */
function readOwned(v: unknown): HuntCharacter['owned'] {
  if (Array.isArray(v)) {
    return v.flatMap((pair: unknown): [number, number][] =>
      Array.isArray(pair) && pair.length === 2 ? [[Number(pair[0]), Number(pair[1])]] : []
    );
  }
  if (!isRecord(v)) return null;
  return Object.keys(v).map((n) => [Number(n), Number(v[n])]);
}

function readAdj(v: unknown): HuntCharacter['adj'] {
  const of = (k: HuntAdjKey): number => (isRecord(v) ? num(v[k]) : 0);
  return {
    ac: of('ac'),
    dr: of('dr'),
    accy: of('accy'),
    crit: of('crit'),
    dodge: of('dodge'),
    maxDmg: of('maxDmg'),
    minDmg: of('minDmg'),
    prev: of('prev'),
    mr: of('mr'),
    encMax: of('encMax'),
    hp: of('hp'),
    hpRegenPct: of('hpRegenPct'),
    maxMana: of('maxMana'),
    sc: of('sc'),
    mpRegen: of('mpRegen'),
    spellDmg: of('spellDmg'),
    stealth: of('stealth')
  };
}

/** A saved character as the simulator reads it. Anything that is not a record reads as a blank one. */
export function readHuntCharacter(raw: unknown): HuntCharacter {
  const c = isRecord(raw) ? raw : {};
  const base = isRecord(c.base) ? c.base : {};
  const ma = isRecord(c.maAdj) ? c.maAdj : {};
  const align = c.align;
  return {
    level: Number(c.level),
    // Only a number names a class or race: text never matches one.
    cls: typeof c.cls === 'number' ? c.cls : null,
    race: typeof c.race === 'number' ? c.race : null,
    align: align === 'good' || align === 'neutral' || align === 'evil' ? align : null,
    base: {
      str: Number(base.str),
      agi: Number(base.agi),
      int: Number(base.int),
      wil: Number(base.wil),
      hea: Number(base.hea),
      chm: Number(base.chm)
    },
    hp: num(c.hp),
    carried: num(c.carried),
    adj: readAdj(c.adj),
    maAdj: { accy: triple(ma.accy), min: triple(ma.min), max: triple(ma.max) },
    heal: num(c.heal),
    healSpell: (c.healSpell ? spellKey(c.healSpell) : null) ?? 0,
    healMode: c.healMode === 'every' ? 'every' : 'needed',
    healEvery: num(c.healEvery),
    buffs: Array.isArray(c.buffs)
      ? c.buffs.map(spellKey).filter((n): n is number => n !== null)
      : [],
    buffsCast: c.buffsCast !== false,
    owned: readOwned(c.owned),
    attack: readAttack(c.attack),
    backstab: !!c.backstab,
    smash: !!c.smash,
    meditate: !!c.meditate,
    mpRest: c.mpRest != null && c.mpRest !== '' ? Number(c.mpRest) : null,
    restFrom: num(c.restFrom),
    restTo: num(c.restTo),
    drag: !!c.drag,
    dragMax: num(c.dragMax),
    fleeAt: num(c.fleeAt),
    deathHours: num(c.deathHours),
    backRank: c.backRank === true,
    seenDmg: num(c.seenDmg),
    seenBackstab: num(c.seenBackstab)
  };
}

/** Whether the simulator can price a character: a level of 1 or more and six stats, each a number. */
export const canPrice = (char: HuntCharacter): boolean =>
  [char.level, ...Object.values(char.base)].every(Number.isFinite) && char.level >= 1;

/** A character from the window or from disk that the simulator can price, or null. */
export function asHuntCharacter(raw: unknown): HuntCharacter | null {
  if (!isRecord(raw)) return null;
  const char = readHuntCharacter(raw);
  return canPrice(char) ? char : null;
}

/** Saved gear as the simulator reads it: only a number names an item. */
export function readHuntGear(raw: unknown): HuntGear {
  const gear: Partial<Record<HuntSlotId, number>> = {};
  if (!isRecord(raw)) return gear;
  for (const id of HUNT_SLOT_IDS) {
    const n = raw[id];
    if (typeof n === 'number') gear[id] = n;
  }
  return gear;
}
