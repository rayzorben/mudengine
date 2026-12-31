/**
 * Every way a sheet can hurt a monster and what each does in a round: MMUD
 * Explorer's GetDamageOutput, over a swing (huntSwing) or a cast (huntCast).
 */
import {
  isSpellMethod,
  spellOf,
  type HuntCharacter,
  type HuntMethod,
  type HuntSwing
} from './huntCharacter';
import { isStock, mobAbil, type HuntData, type HuntTarget } from './huntData';
import { spellCast, spellsFor, type HuntCast } from './huntCast';
import type { HuntSheet } from './huntSheet';
import { calculateAttack, type HuntAttackType, type HuntSwingResult } from './huntSwing';

/** What one method does to one monster in a round. */
export interface HuntDamageOut {
  /** The monster cannot be hurt this way at all. */
  readonly immune: boolean;
  readonly avg: number;
  readonly first: number;
  readonly min: number;
  readonly mana: number;
  readonly best: HuntSwingResult | null;
  readonly cast?: HuntCast;
  readonly area?: boolean;
  /** Absent only for a spell the data does not have. */
  readonly method?: HuntMethod;
  readonly cv?: number;
  /** The magic level a weapon needs to touch the monster. */
  readonly needs?: number;
}

export const ATTACK_TYPE: Readonly<Record<HuntSwing, HuntAttackType>> = {
  punch: 1,
  kick: 2,
  jumpkick: 3,
  attack: 5,
  bash: 6,
  smash: 7
};
export const BACKSTAB_TYPE: HuntAttackType = 4;

/** Every way this sheet can hurt a monster, weapon first, then a Mystic's blows, then spells by number. */
export function methodsFor(
  D: HuntData,
  sheet: HuntSheet,
  char: Pick<HuntCharacter, 'cls' | 'level' | 'align'>
): HuntMethod[] {
  const out: HuntMethod[] = [];
  if (sheet.weapon) {
    out.push('attack');
    if (sheet.canBash) out.push('bash');
    if (sheet.canSmash) out.push('smash');
  }
  if (sheet.mystic && sheet.ma.skill[0] > 0) out.push('punch');
  if (sheet.mystic && sheet.ma.skill[1] > 0) out.push('kick');
  if (sheet.mystic && sheet.ma.skill[2] > 0) out.push('jumpkick');
  if (sheet.maxMana > 0)
    for (const n of spellsFor(D, char, 'damage')) {
      const sp = D.spells[n];
      if (sp && sp.mana <= sheet.maxMana) out.push(`spell:${n}`);
    }
  return out;
}

/** A method as a player reads it: the swing's command, or the spell's name and what is typed to cast it. */
export function methodName(D: HuntData, id: HuntMethod): string {
  if (!isSpellMethod(id)) return id;
  const sp = D.spells[spellOf(id)];
  return sp ? sp.name + (sp.sh ? ' (' + sp.sh + ')' : '') : id;
}

/** A monster's dodge as an attack reads it. Only stock has a use for a negative one. */
const mobDodge = (D: HuntData, mob: HuntTarget): number =>
  isStock(D) ? mobAbil(mob, 34) || 0 : Math.max(0, mobAbil(mob, 34) || 0);

/** GetDamageOutput for one monster and one way of attacking it. */
export function damageOutput(
  D: HuntData,
  sheet: HuntSheet,
  mob: HuntTarget,
  method: HuntMethod
): HuntDamageOut {
  if (isSpellMethod(method)) {
    const c = spellCast(D, sheet, spellOf(method), mob);
    if (!c) return { immune: false, avg: 0, first: 0, min: 0, mana: 0, best: null };
    return {
      immune: c.immune,
      avg: c.avg,
      first: c.avg,
      min: c.min,
      mana: c.mana,
      area: c.area,
      best: null,
      cast: c,
      method,
      cv: c.cv
    };
  }
  const type = ATTACK_TYPE[method];
  const martial = type >= 1 && type <= 3;
  const magic = mobAbil(mob, 28) || 0;
  const reach = martial ? sheet.hitMagicNoWeapon : sheet.hitMagic;
  if (magic > Math.max(0, reach))
    return { immune: true, avg: 0, first: 0, min: 0, mana: 0, best: null, needs: magic, method };
  const best = calculateAttack(D, sheet, type, mob.ac, mob.dr, mobDodge(D, mob), mob.bs || 0);
  if (!best) return { immune: false, avg: 0, first: 0, min: 0, mana: 0, best: null, method };
  return {
    immune: false,
    avg: best.roundTotal,
    first: best.first,
    min: best.minRound,
    mana: 0,
    best,
    method,
    cv: best.cv
  };
}

/** The opening backstab's damage, already weighed by its chance to land. */
export function surpriseOutput(D: HuntData, sheet: HuntSheet, mob: HuntTarget): number {
  if (!sheet.weapon || !(sheet.classStealth || sheet.raceStealth)) return 0;
  const magic = mobAbil(mob, 28) || 0;
  if (magic > Math.max(0, sheet.hitMagic)) return 0;
  const b = calculateAttack(D, sheet, BACKSTAB_TYPE, mob.ac, mob.dr, mobDodge(D, mob), mob.bs || 0);
  // DEVIATION: Explorer credits the whole blow whether or not it lands; here it is weighed by its hit chance.
  return b ? (b.avgHit + b.extraHit) * (b.hitPct / 100) : 0;
}
