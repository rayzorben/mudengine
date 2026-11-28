/**
 * What a spell does at a level, read the way MMUD Explorer reads it
 * (modMMudDatabase.bas GetSpellMinDamage, GetSpellMaxDamage, GetSpellDuration;
 * modMMudFunc.bas GetSpellCastChance, GetCurrentSpellMinMax). Explorer has two
 * rules for when a figure grows with level, and both are kept as it has them.
 */
import { STOCK_SPELL_HIT_CAP, type HuntData, type HuntSpell } from './huntData';
import { fix } from './huntMath';

/** A spell ability's value, or -1 where the spell does not carry it. */
export function spellAbil(s: HuntSpell, a: number): number {
  const hit = s.ab.find(([x]) => x === a);
  return hit ? hit[1] : -1;
}

/** The level a spell works at: held to its cap, then raised to what it requires. A monster casts at its own. */
export function spellLevel(s: HuntSpell, lvl: number, forMonster: boolean): number {
  if (!forMonster || lvl === 0) {
    if (lvl > s.cap && s.cap > 0) lvl = s.cap;
    if (lvl < s.req) lvl = s.req;
  }
  return lvl;
}

/** GetSpellMinDamage's rule: a figure grows unless its divisor is 0 or the level is under 1. */
export const grownAtLevel = (base: number, inc: number, per: number, lvl: number): number =>
  per === 0 || lvl < 1 ? base : base + fix((inc / per) * lvl);

/** GetCurrentSpellMinMax's rule: a figure grows unless its divisor or its increment is 0. */
export const grownIfRising = (base: number, inc: number, per: number, lvl: number): number =>
  per === 0 || inc === 0 ? base : base + fix((inc / per) * lvl);

export type HuntSpellEnd = 'min' | 'max';

/** Damage of one cast, or of as many casts as a round's energy holds for a character. */
export function spellDamage(
  D: HuntData,
  n: number,
  which: HuntSpellEnd,
  castLevel: number,
  forMonster: boolean,
  energyRem = 1000
): number {
  const s = D.spells[n];
  if (!s) return 0;
  let does = false;
  let val = 0;
  let endCast = 0;
  for (const [a, v] of s.ab) {
    if (a === 1 || a === 8 || a === 17) {
      does = true;
      if (v !== 0) val = v;
    } else if (a === 151) endCast = v;
  }
  if (val === 0) {
    if (!does) return 0;
    const lvl = spellLevel(s, castLevel, forMonster);
    val =
      which === 'min'
        ? grownAtLevel(s.mnb, s.mni, s.mnl, lvl)
        : grownAtLevel(s.mxb, s.mxi, s.mxl, lvl);
  }
  if (forMonster) return val;
  let rem = (energyRem || 1000) - s.en;
  if (rem < 1) rem = 1;
  if (rem >= 143 && s.en >= 143) {
    if (!endCast) {
      if (s.en <= 500) val += val * fix(rem / s.en);
    } else val += spellDamage(D, endCast, which, castLevel, forMonster, rem);
  }
  return val;
}

export function spellDuration(
  D: HuntData,
  n: number,
  castLevel: number,
  forMonster: boolean
): number {
  const s = D.spells[n];
  if (!s) return 0;
  return grownAtLevel(s.dur, s.di, s.dl, spellLevel(s, castLevel, forMonster));
}

/** Percent of casts that go off. */
export function castChance(sp: HuntSpell, sc: number, stock: boolean): number {
  if (!(sc > 0) || sp.diff >= 200) return 100;
  let c = sc + sp.diff;
  if (c < 0) c = 0;
  // Stock lets one cast in fifty fail whatever the spellcasting, except a Mystic's kai.
  const cap = stock && sp.mag !== 5 ? STOCK_SPELL_HIT_CAP : 100;
  if (c > cap) c = cap;
  return c;
}

export interface HuntCastRoll {
  readonly lvl: number;
  readonly mn: number;
  readonly mx: number;
  readonly dur: number;
}

/** The level a character casts a spell at and its roll there (GetCurrentSpellMinMax). */
export function castRoll(sp: HuntSpell, level: number): HuntCastRoll {
  let lvl = level;
  if (lvl < sp.req) lvl = sp.req;
  if (lvl > sp.cap && sp.cap > 0) lvl = sp.cap;
  const mn = grownIfRising(sp.mnb, sp.mni, sp.mnl, lvl);
  const mx = grownIfRising(sp.mxb, sp.mxi, sp.mxl, lvl);
  let dur = fix(grownIfRising(sp.dur, sp.di, sp.dl, lvl));
  if (dur < 1) dur = 1;
  return { lvl, mn, mx, dur };
}
