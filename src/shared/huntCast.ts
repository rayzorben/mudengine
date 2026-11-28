/**
 * A round of casting a spell at one monster, and which spells a character can
 * cast: MMUD Explorer's CalculateSpellCast, CalculateResistDamage and
 * SpellIsUsable (modMMudFunc.bas), as the planner's sim.js ports them.
 */
import type { HuntCharacter } from './huntCharacter';
import {
  hasAbility,
  index,
  isStock,
  mobAbil,
  type HuntData,
  type HuntSpell,
  type HuntTarget
} from './huntData';
import { fix, vbRound } from './huntMath';
import type { HuntSheet } from './huntSheet';
import { castChance, castRoll } from './huntSpell';

/** Target types that hit the whole room. */
export const AREA_TARGETS: readonly number[] = [11, 12];

export interface HuntCast {
  /** How far a round strays from its average: standard deviation over mean. */
  readonly cv: number;
  readonly spell: number;
  readonly name: string;
  readonly short: string;
  readonly level: number;
  /** Casts a round, the percent that go off, and the percent the monster shrugs off whole. */
  readonly casts: number;
  readonly chance: number;
  readonly fullResist: number;
  /** Mana a round. */
  readonly mana: number;
  readonly immune: boolean;
  readonly avg: number;
  readonly min: number;
  readonly heals: number;
  readonly perCast: number;
  /** Hits the whole room. */
  readonly area: boolean;
  readonly dur: number;
}

function resistDamage(dmg: number, mr: number, antiMagic: boolean): number {
  if (mr <= 0) mr = 1;
  let r = 0;
  if (antiMagic) {
    r = fix(mr / 2);
    if (r > 75) r = 75;
  } else if (mr > 51) {
    r = fix((mr - 50) / 2);
    if (r > 50) r = 50;
  }
  if (r > 0) dmg = dmg * (1 - r / 100);
  else if (!antiMagic && mr < 50) dmg = dmg + (dmg * (50 - mr)) / 100;
  return vbRound(dmg);
}

/** The monster's resistance to the spell's element, as a percent. */
function elementOf(sp: HuntSpell, mob: HuntTarget): number {
  const ability =
    sp.at === 0 ? 3 : sp.at === 1 ? 5 : sp.at === 2 ? 65 : sp.at === 3 ? 66 : sp.at === 5 ? 147 : 0;
  return ability ? (mobAbil(mob, ability) ?? 0) : 0;
}

/** One round of casting spell `n` at a monster; null where the data has no such spell. */
export function spellCast(
  D: HuntData,
  sheet: HuntSheet,
  n: number,
  mob: HuntTarget
): HuntCast | null {
  const sp = D.spells[n];
  if (!sp) return null;
  const roll = castRoll(sp, sheet.level);
  const immuLevel = mobAbil(mob, 139) || 0;
  const antiMagic = mobAbil(mob, 51) != null;
  const living = mobAbil(mob, 109) == null;
  const animal = mobAbil(mob, 78) != null;
  let valid = immuLevel === 0 || roll.lvl > immuLevel;
  for (const [a] of sp.ab) {
    if (a === 23 && !mob.und) valid = false;
    if (a === 80 && !animal) valid = false;
    if (a === 108 && !living) valid = false;
  }
  const element = elementOf(sp, mob);
  const mult = sheet.spellDmg > 0 ? 1 + vbRound(sheet.spellDmg / 100, 2) : 1;
  const avgCast = fix(vbRound((roll.mn + roll.mx) / 2) * mult);
  const minCast = fix(roll.mn * mult);
  const nonMagic = hasAbility(sp.ab, 144);
  const mr = mob.mr || 0;
  let dmg = 0;
  let min = 0;
  let heals = 0;
  const elem = (v: number): number => (element ? vbRound(v - vbRound(v * (element / 100))) : v);
  for (const [a, v] of sp.ab) {
    if (a === 1) {
      dmg += v === 0 ? avgCast : v;
      min += v === 0 ? minCast : v;
      dmg = elem(dmg);
    } else if (a === 8) {
      if (v === 0) {
        dmg += avgCast;
        min += minCast;
        heals += avgCast;
      } else {
        dmg = v;
        min = v;
        heals = v;
      }
    } else if (a === 17) {
      let t = v === 0 ? avgCast : v;
      let tm = v === 0 ? minCast : v;
      if (mr > 0 && !nonMagic) {
        t = resistDamage(t, mr, antiMagic);
        tm = resistDamage(tm, mr, antiMagic);
      }
      dmg += t;
      min += tm;
      dmg = elem(dmg);
      min = elem(min);
    } else if (a === 18) heals += v === 0 ? avgCast : v;
  }
  let fullResist = 0;
  if (mr > 0 && (sp.res === 2 || (sp.res === 1 && antiMagic)))
    fullResist = Math.min(98, fix(mr / 2));
  const casts = sp.en > 0 && sp.en <= 500 ? fix(1000 / sp.en) : 1;
  const chance = castChance(sp, sheet.sc, isStock(D));
  const k = casts * (chance / 100) * (1 - fullResist / 100);
  // A cast lands or fails, and a landed one rolls between its least and most.
  const q = casts > 0 ? k / casts : 0;
  const spread = dmg > 0 ? (2 * Math.max(0, dmg - min)) ** 2 / 12 : 0;
  const cv =
    q > 0 && dmg > 0
      ? Math.sqrt(Math.max(0, q * (dmg * dmg + spread) - q * q * dmg * dmg) / casts) / (q * dmg)
      : 0;
  return {
    cv,
    spell: n,
    name: sp.name,
    short: sp.sh,
    level: roll.lvl,
    casts,
    chance,
    fullResist,
    mana: sp.mana * casts,
    immune: !valid,
    avg: valid ? vbRound(dmg * k) : 0,
    min: valid ? vbRound(min * k) : 0,
    heals: vbRound(heals * k),
    perCast: dmg,
    area: AREA_TARGETS.includes(sp.tg),
    dur: roll.dur
  };
}

const DAMAGE_TARGETS: readonly number[] = [4, 6, 8, 9, 11, 12];
/** Target types that reach the caster or a party member. */
const FRIENDLY_TARGETS: readonly number[] = [0, 1, 2, 6, 10, 13];

/** The spell numbers of the data, lowest first, which is the order the planner's page lists them in. */
const spellNumbers = (D: HuntData): number[] => Object.keys(D.spells).map(Number);

/** Spells a class can learn and cast at this level (SpellIsUsable with "and learnable"). */
export function spellsFor(
  D: HuntData,
  char: Pick<HuntCharacter, 'cls' | 'level' | 'align'>,
  kind: 'damage' | 'heal'
): number[] {
  const cls = char.cls === null ? undefined : index(D).cls.get(char.cls);
  const out: number[] = [];
  if (!cls) return out;
  for (const n of spellNumbers(D)) {
    const sp = D.spells[n];
    if (!sp || !sp.lrn) continue;
    if (kind === 'damage' && !sp.ab.some(([a]) => a === 1 || a === 8 || a === 17)) continue;
    if (kind === 'heal' && !hasAbility(sp.ab, 18)) continue;
    if (kind === 'damage' && !DAMAGE_TARGETS.includes(sp.tg)) continue;
    if (kind === 'heal' && !FRIENDLY_TARGETS.includes(sp.tg)) continue;
    if (sp.mag !== 0) {
      if (!cls.mag || cls.mag !== sp.mag) continue;
      if (cls.mlvl > 0 && cls.mlvl < sp.mlvl) continue;
    }
    if (sp.cls.length > 2 && sp.cls !== '(*)' && !sp.cls.includes('(' + cls.n + ')')) continue;
    if (char.level < sp.req) continue;
    let ok = true;
    for (const [a] of sp.ab) {
      if (a === 97 || a === 98 || a === 112) {
        if (char.align === 'good' && a !== 97) ok = false;
        if (char.align === 'neutral' && a !== 112) ok = false;
        if (char.align === 'evil' && a !== 98) ok = false;
      }
      if (
        (a === 110 && char.align === 'good') ||
        (a === 113 && char.align === 'neutral') ||
        (a === 111 && char.align === 'evil')
      )
        ok = false;
    }
    if (ok) out.push(n);
  }
  return out;
}

const BUFF_ABILS: ReadonlySet<number> = new Set([
  2, 7, 10, 22, 24, 25, 34, 36, 4, 58, 88, 123, 142, 69, 70, 145, 165, 3, 5, 65, 66, 147, 44, 45,
  46, 47, 48, 49
]);

/** Spells that can be kept up on a character for what they add to its sheet, by name. */
export function buffSpells(D: HuntData): number[] {
  const named: { n: number; name: string }[] = [];
  for (const n of spellNumbers(D)) {
    const sp = D.spells[n];
    if (!sp) continue;
    if (
      sp.lrn &&
      sp.dur > 0 &&
      FRIENDLY_TARGETS.includes(sp.tg) &&
      sp.ab.some(([a]) => BUFF_ABILS.has(a))
    )
      named.push({ n, name: sp.name });
  }
  return named.sort((a, b) => a.name.localeCompare(b.name)).map((x) => x.n);
}
