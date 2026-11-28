/**
 * A round of blows against one monster: MMUD Explorer's CalculateAttack with
 * CalculateAttackDefense, CalcDodgeVSAccuracy, CalcEnergyUsed and
 * CalcQuickAndDeadlyBonus (modMMudFunc.bas). Where this leaves Explorer on
 * purpose is marked DEVIATION, as in the planner's sim.js it is ported from.
 */
import {
  GMUD_DODGE_CAP,
  GMUD_DODGE_SOFTCAP,
  GMUD_HIT_CAP,
  GMUD_HIT_MIN,
  GMUD_MAX_SWINGS,
  STOCK_DODGE_CAP,
  STOCK_HIT_CAP,
  STOCK_HIT_MIN,
  STOCK_MAX_SWINGS,
  isStock,
  type HuntData,
  type HuntItem
} from './huntData';
import { fix, gmudDiminishing, idiv, vbRound } from './huntMath';
import type { HuntSheet } from './huntSheet';
import { spellDamage, spellDuration } from './huntSpell';

/** 1 punch, 2 kick, 3 jumpkick, 4 backstab (one blow), 5 attack, 6 bash, 7 smash. */
export type HuntAttackType = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** A spell a weapon casts when it lands. */
export interface HuntProc {
  readonly spell: number;
  readonly name: string;
  readonly mn: number;
  readonly mx: number;
  readonly pct: number;
  readonly dur: number;
}

export interface HuntSwingResult {
  /** How far a round strays from its average: standard deviation over mean. */
  readonly cv: number;
  readonly type: HuntAttackType;
  readonly accy: number;
  readonly crit: number;
  readonly qnd: number;
  readonly energy: number;
  readonly swings: number;
  readonly dMin: number;
  readonly dMax: number;
  readonly avgHit: number;
  readonly avgCrit: number;
  readonly maxCrit: number;
  readonly hitPct: number;
  readonly dodgePct: number;
  readonly extraSwing: number;
  readonly extraHit: number;
  readonly roundPhysical: number;
  readonly roundTotal: number;
  /** The first round, which has only whole swings. */
  readonly first: number;
  readonly minRound: number;
  readonly procs: readonly HuntProc[];
}

function calcEnergyUsed(
  combat: number,
  level: number,
  speed: number,
  agi: number,
  str: number,
  encPct: number,
  strReq: number
): number {
  let e = fix((speed * 1000) / fix(((level * (combat + 2) + 45) * (agi + 150)) / 6));
  if (str > 0 && str < strReq) e = fix((((strReq - str) * 3 + 200) * e) / 200);
  if (encPct >= 0) e = fix((e * (fix(encPct / 2) + 75)) / 100);
  return e;
}

function calcQnD(energy: number, stock: boolean, agi: number, encPct: number): number {
  if (stock) {
    if (energy >= 200 || encPct > 66) return 0;
    let q = 200 - energy + fix((agi - 50) / 10);
    if (q > 20) q = 20;
    return encPct >= 33 ? fix(q / 2) : q;
  }
  if (energy >= 200) return 0;
  // The server's own sum (GreaterMUD Player.CalcQuickAndDeadlyBonus): the energy left after six swings, over 40.
  // Paradigm's `st a` prints 18 at 24.39 swings, 17 at 20, 9 at 9.804, 8 at 9.174 (Brackle, 2026-11-22) and
  // 8 at 8.929 (Festus, 2026-11-20): all five fit. Explorer's five swings fit only the last.
  return Math.max(0, Math.floor((1000 - energy * GMUD_MAX_SWINGS) / 40));
}

function dodgeVsAccuracy(rawDodge: number, accy: number, stock: boolean): number {
  if (rawDodge < 0) return 0;
  if (stock) {
    // The dll: no dodge against an accuracy of 8 or less, else dodge * 10 over an eighth of the accuracy.
    if (!(accy > 8)) return 0;
    const pct = idiv(rawDodge * 10, Math.max(1, idiv(accy, 8)));
    return pct > STOCK_DODGE_CAP ? STOCK_DODGE_CAP : pct;
  }
  let t = vbRound((accy * accy) / 14 / 10);
  if (t < 1) t = 1;
  let pct = vbRound((rawDodge * rawDodge) / t);
  if (pct > GMUD_DODGE_SOFTCAP)
    pct = vbRound(GMUD_DODGE_SOFTCAP + gmudDiminishing(pct - GMUD_DODGE_SOFTCAP, 4));
  if (pct > GMUD_DODGE_CAP) pct = GMUD_DODGE_CAP;
  return pct < 0 ? 0 : pct;
}

/** CalculateAttackDefense for the character against a monster. `backstab` reads AC a quarter and adds BS defence. */
function hitChanceVs(
  accy: number,
  ac: number,
  dodge: number,
  backstab: boolean,
  bsDefense: number,
  stock: boolean
): { hit: number; dodgePct: number } {
  let accTemp = idiv(accy * accy, 140);
  if (accTemp < 1) accTemp = 1;
  let hit: number;
  if (ac <= 0) hit = 100;
  else {
    const def = backstab ? Math.max(0, idiv(ac, 4) + bsDefense) : ac;
    // A stock backstab is the accuracy less the defence, with no squares.
    hit = stock && backstab ? accy - def : 100 - idiv(def * def, accTemp);
  }
  const hitMin = stock ? STOCK_HIT_MIN : GMUD_HIT_MIN;
  const hitCap = stock ? STOCK_HIT_CAP : GMUD_HIT_CAP;
  if (hit < hitMin) hit = hitMin;
  if (hit > hitCap) hit = hitCap;
  let dodgePct = dodge > 0 ? dodgeVsAccuracy(dodge, accy, stock) : 0;
  if (stock && backstab) dodgePct = idiv(dodgePct, 5);
  return { hit, dodgePct };
}

/** A weapon's procs: abilities 114 (percent) then 43 (casts spell), read the way CalculateAttack reads them. */
function weaponProc(D: HuntData, weapon: HuntItem): HuntProc[] {
  const stock = isStock(D);
  let pct = 0;
  let ignoreNext = false;
  const procs: HuntProc[] = [];
  for (const [ab, v] of weapon.ab) {
    if (ab === 114) pct = v;
    else if (ab === 1114) {
      if (!stock) ignoreNext = true;
    } else if (ab === 43) {
      if (ignoreNext) {
        ignoreNext = false;
        continue;
      }
      if (!pct) continue; // Explorer's pattern needs the percent, so a proc with none counts nothing
      const sp = D.spells[v];
      if (!sp) continue;
      const does = sp.ab.some(([x]) => x === 1 || x === 17 || x === 8);
      if (!does) continue;
      const mn = Math.abs(spellDamage(D, v, 'min', 0, false));
      const mx = Math.abs(spellDamage(D, v, 'max', 0, false));
      const dur = spellDuration(D, v, 0, false);
      procs.push({ spell: v, name: sp.name, mn, mx, pct, dur });
    }
  }
  return procs;
}

/** What a swing starts from: its accuracy, its roll, and what it costs to make. */
interface Blow {
  accy: number;
  dMin: number;
  dMax: number;
  speed: number;
  strReq: number;
}

type MartialIndex = 0 | 1 | 2;
const martialIndex = (type: HuntAttackType): MartialIndex | null =>
  type === 1 ? 0 : type === 2 ? 1 : type === 3 ? 2 : null;

function martialBlow(sheet: HuntSheet, kind: MartialIndex, stock: boolean): Blow {
  const lvl = sheet.level;
  const skill = sheet.ma.skill[kind];
  const speed = kind === 0 ? 1150 : kind === 1 ? 1400 : stock ? 1900 : 2800;
  let dMin: number;
  let dMax: number;
  if (stock) {
    // Stock multiplies the skill by the level, which stops counting at 20.
    const cap = Math.min(lvl, 20);
    dMin = skill * cap;
    if (dMin < 0) dMin += 7; // it's in the dll
    dMin = fix(dMin / 8) + 2;
    if (kind === 0) {
      dMax = skill * (cap + 3);
      if (dMax < 0) dMax += 3; // it's in the dll
      dMax = fix(dMax / 4) + 6;
    } else dMax = fix((skill * cap) / 6) + (kind === 1 ? 7 : 8);
  } else {
    // The server divides whole numbers (PunchCombatRound.cs and its two siblings); Explorer's VB rounds to nearest.
    const fl = Math.floor;
    let t = lvl < 20 ? fl(lvl / 8) + 2 : Math.max(5, fl(lvl / 6));
    dMin = t + skill;
    if (kind === 0) t = lvl < 20 ? fl((lvl + 3) / 4) + 6 : Math.max(12, fl(lvl / 4));
    else if (kind === 1) t = lvl < 20 ? fl(lvl / 5) + 7 : Math.max(10, fl(lvl / 4));
    else t = lvl < 20 ? fl(lvl / 6) + 7 : Math.max(10, fl(lvl / 4));
    dMax = t + skill;
  }
  // "weapon accuracy does not count towards mystic attacks"
  const accy = sheet.accuracy - (sheet.weapon ? sheet.weapon.acc : 0);
  return { accy, dMin, dMax, speed, strReq: 0 };
}

function weaponBlow(sheet: HuntSheet, w: HuntItem, type: HuntAttackType): Blow {
  const accy = type === 6 ? sheet.accuracyBash : type === 7 ? sheet.accuracySmash : sheet.accuracy;
  return { accy, dMin: w.mn, dMax: w.mx, speed: w.sp, strReq: w.sr };
}

/** Damage a round against one monster's AC, DR, dodge and backstab defence; null where the sheet cannot swing so. */
export function calculateAttack(
  D: HuntData,
  sheet: HuntSheet,
  type: HuntAttackType,
  vsAC: number,
  vsDR: number,
  vsDodge: number,
  vsBS = 0
): HuntSwingResult | null {
  const st = sheet.stats;
  const stock = isStock(D);
  const kind = martialIndex(type);
  const w = kind !== null ? null : sheet.weapon;
  let blow: Blow;
  if (kind !== null) {
    if (!(sheet.ma.skill[kind] > 0)) return null;
    blow = martialBlow(sheet, kind, stock);
  } else if (w) blow = weaponBlow(sheet, w, type);
  else return null;
  let { accy, dMin, dMax } = blow;
  const { speed, strReq } = blow;
  let crit = sheet.critNoQnD;
  let energy: number;
  let qnd = 0;
  if (type === 4 || type === 7) energy = 1000;
  else
    energy = calcEnergyUsed(sheet.combat, sheet.level, speed, st.agi, st.str, sheet.encPct, strReq);
  if (st.str >= strReq && type !== 4 && type !== 6 && type !== 7) {
    qnd = calcQnD(energy, stock, st.agi, sheet.encPct);
    crit += qnd;
  }
  if (stock) {
    if (crit > 40) crit = Math.min(99, 40 + fix((crit - 40) / 3)); // diminishing returns
  } else if (crit > 65) crit = 65;
  if (type === 6) energy *= 2;
  if (energy < 1) energy = 1;
  let swings = vbRound(1000 / energy, 4);
  const maxSwings = stock ? STOCK_MAX_SWINGS : GMUD_MAX_SWINGS;
  if (swings > maxSwings) swings = maxSwings;
  dMin += sheet.minDmg;
  dMax += sheet.maxDmg;
  if (dMin > dMax) dMin = dMax;
  if (dMin < 0) dMin = 0;
  if (dMax < 0) dMax = 0;
  let pre = 1;
  let multMin = 1;
  let multMax = 1;
  if (kind !== null) {
    accy += sheet.ma.accy[kind];
    dMin += sheet.ma.dmg[kind] + (sheet.ma.minAdj[kind] || 0);
    dMax += sheet.ma.dmg[kind] + (sheet.ma.maxAdj[kind] || 0);
    // Stock multiplies a kick and a jumpkick before the roll and takes no accuracy off them.
    if (type === 2) {
      if (stock) pre = 1.33;
      else {
        multMin = multMax = 1.33;
        accy -= 10;
      }
    }
    if (type === 3) {
      if (stock) pre = 1.66;
      else {
        multMin = multMax = 1.66;
        accy -= 15;
      }
    }
  } else if (type === 4) {
    crit = 0;
    const t = sheet.level * 2 + fix(sheet.stealth / 10);
    dMin = dMin * 2 + t + sheet.bsMin;
    dMax = dMax * 2 + t + sheet.bsMax;
    if (!sheet.classStealth) {
      dMin = fix((dMin * 75) / 100);
      dMax = fix((dMax * 75) / 100);
    }
    if (sheet.classStealth || stock) {
      dMin = fix(((sheet.level + 100) * dMin) / 100);
      dMax = fix(((sheet.level + 100) * dMax) / 100);
    }
    if (stock) {
      // Accuracy worn does not count towards a stock backstab.
      accy =
        fix((sheet.stealth + st.agi) / 2) +
        fix(sheet.bsAccy / 2) +
        (sheet.classStealth ? 5 : -15) +
        sheet.accyAbils;
    } else {
      accy = vbRound(sheet.stealth / 3 + (st.agi - 50 + sheet.level) / 2) + 15 + sheet.bsAccy;
      if (st.str < strReq) accy -= 15;
      accy += sheet.accyAbils + sheet.accyItems;
    }
  } else if (type === 6) {
    crit = 0;
    pre = 1.1;
    multMin = stock ? 3 : 2.5;
    multMax = 3;
    accy -= 15;
  } else if (type === 7) {
    crit = 0;
    pre = 1.2;
    multMin = 5;
    multMax = 5;
    accy -= 25;
  }
  if (accy < 8) accy = 8;
  let hitPct = 100;
  let dodgePct = 0;
  if (vsAC > 0 || vsDodge > 0) {
    const d = hitChanceVs(accy, vsAC, vsDodge, type === 4, vsBS, stock);
    hitPct = d.hit;
    dodgePct = d.dodgePct;
    if (dodgePct > 0) hitPct = hitPct * (1 - dodgePct / 100);
  }
  let hit = hitPct / 100;
  if (stock && vsDodge < 0 && vsAC > 0) {
    // The dll lets a blow at a monster with negative dodge pass the AC check some of the time and land 99 in 100.
    // Explorer scales the hit chance for it, and keeps the chance in a VB Currency of four decimal places.
    const pass = (vsDodge + 100) / 100;
    hitPct = 99 * pass + hitPct * (1 - pass);
    if (hitPct < STOCK_HIT_MIN) hitPct = STOCK_HIT_MIN;
    hit = vbRound(hitPct / 100, 4);
  }
  if (pre > 1) {
    dMin = fix(dMin * pre);
    dMax = fix(dMax * pre);
  }
  let minCrit = 0;
  let maxCrit = 0;
  let avgCrit = 0;
  if (crit > 0) {
    // DEVIATION: Explorer leaves a kick's 1.33 and a jumpkick's 1.66 off the critical hit. The server rolls the
    // crit, then multiplies (PlayerAttackType.cs), and its `st a` row needs it: Brackle's jumpkick, 49-116 at
    // 54% crits, prints 1358 a round, and 907 without.
    minCrit = fix(dMax * 2 * multMin);
    maxCrit = fix(dMax * 4 * multMax);
    avgCrit = Math.max(0, vbRound((minCrit + maxCrit) / 2) - vsDR);
    minCrit = Math.max(0, minCrit - vsDR);
    maxCrit = Math.max(0, maxCrit - vsDR);
  }
  if (stock) {
    // Stock takes the monster's DR off before a bash or a smash multiplies.
    dMin = Math.max(0, fix((dMin - vsDR) * multMin));
    dMax = Math.max(0, fix((dMax - vsDR) * multMax));
  } else {
    dMin = Math.max(0, fix(dMin * multMin) - vsDR);
    dMax = Math.max(0, fix(dMax * multMax) - vsDR);
  }
  const avgHit = vbRound((dMin + dMax) / 2);

  let extraSwing = 0;
  let extraHit = 0;
  const procs = w ? weaponProc(D, w) : [];
  for (const proc of procs) {
    // One tick of a lasting proc is spread over the swings.
    if (proc.dur > 0) extraHit = vbRound((proc.mn + proc.mx) / 2 / swings);
    else extraHit = vbRound((proc.mn + proc.mx) / 2, 2);
    extraSwing = vbRound(extraHit * vbRound(proc.pct / 100, 2));
  }
  const p = crit / 100;
  const perSwing = (1 - p) * avgHit + p * avgCrit;
  const roundPhysical = vbRound(perSwing * swings * hit);
  const roundTotal = roundPhysical + vbRound(extraSwing * swings * hit);
  const first = vbRound(perSwing * fix(swings) * hit) + vbRound(extraSwing * fix(swings) * hit);
  const minRound = vbRound(((1 - p) * dMin + p * minCrit) * fix(swings) * hit);
  // How far a round strays from its average: each swing misses, hits or crits, each over its own range.
  const m2 = (lo: number, hi: number): number => ((lo + hi) / 2) ** 2 + (hi - lo) ** 2 / 12;
  const sw1 = hit * perSwing;
  const sw2 = hit * ((1 - p) * m2(dMin, dMax) + p * m2(minCrit, maxCrit));
  const cv = sw1 > 0 && swings > 0 ? Math.sqrt(Math.max(0, sw2 - sw1 * sw1) / swings) / sw1 : 0;
  return {
    cv,
    type,
    accy,
    crit,
    qnd,
    energy,
    swings,
    dMin,
    dMax,
    avgHit,
    avgCrit,
    maxCrit,
    hitPct: vbRound(hitPct, 1),
    dodgePct,
    extraSwing,
    extraHit,
    roundPhysical,
    roundTotal,
    first,
    minRound,
    procs
  };
}
