/**
 * What a monster does to a character, round by round: MMUD Explorer's
 * PopulateMonsterDataToAttackSim (modMMudDatabase.bas) and
 * clsMonsterAttackSim.RunSim. Where this leaves Explorer on purpose is marked
 * DEVIATION, as in the planner's sim.js it is ported from.
 */
import {
  GMUD_DODGE_CAP,
  GMUD_DODGE_SOFTCAP,
  GMUD_HIT_CAP,
  GMUD_HIT_MIN,
  STOCK_DODGE_CAP,
  STOCK_HIT_CAP,
  STOCK_HIT_MIN,
  hasAbility,
  isEvil,
  isStock,
  type HuntData,
  type HuntMonster,
  type HuntSpell
} from './huntData';
import { fix, gmudDiminishing, mulberry32, vbRound } from './huntMath';
import type { HuntResists, HuntSheet } from './huntSheet';
import { spellAbil, spellDamage, spellDuration } from './huntSpell';

/** One of a monster's five attacks, ready to roll. */
export interface HuntFoeBlow {
  /** 0 none, 1 a blow, 2 a spell. */
  readonly type: number;
  readonly energy: number;
  readonly chance: number;
  readonly min: number;
  readonly max: number;
  /** Accuracy for a blow, percent for a spell. */
  readonly success: number;
  readonly resist: number;
  readonly spellType: number;
  /** Rounds a lasting spell runs, its own or the one the blow carries. */
  readonly dur: number;
  /** 1 where magic resistance cuts the damage. */
  readonly mrDmg: number;
  /** The spell a blow carries when it lands. */
  readonly hsMin: number;
  readonly hsMax: number;
  readonly hsType: number;
  readonly name: string;
}

/** One of the five spells a monster may cast between rounds. */
export interface HuntFoeBetweenCast {
  readonly chance: number;
  readonly min: number;
  readonly max: number;
  readonly dur: number;
  readonly resist: number;
  readonly mrDmg: number;
  readonly spellType: number;
}

export interface HuntFoeSetup {
  readonly atk: readonly HuntFoeBlow[];
  readonly btw: readonly HuntFoeBetweenCast[];
  readonly energy: number;
}

/** What the wearer's gear and race keep off: spells negated, and poison. */
export type HuntWard = Pick<HuntSheet, 'neg' | 'poisonImmune'>;

/** What a monster's rolls are made against. */
export interface HuntDefence {
  readonly ac: number;
  readonly dr: number;
  readonly mr: number;
  readonly dodge: number;
  /** Protection from evil, where the monster is evil. */
  readonly prev: number;
  readonly res: HuntResists;
  /** Least chance in a hundred that a blow lands; null takes the rules' own. */
  readonly hitMin: number | null;
  readonly antiMagic: boolean;
  readonly stock: boolean;
}

export interface HuntFoeDamage {
  /** Damage a round: all of it, the blows' share, the spells' share, and the worst round. */
  readonly avg: number;
  readonly phys: number;
  readonly spell: number;
  readonly max: number;
  /** What each simulated round did; absent for a monster that does nothing. */
  readonly per?: Uint16Array;
}

const SPELL_TYPE_NONE = 4;
const ATTACKS = 5;

/** The damage a monster's spell does at the level it is cast at, and whether magic resistance cuts it. */
function castFigures(
  D: HuntData,
  sp: HuntSpell,
  n: number,
  lvl: number
): { mrDmg: number; min: number; max: number } {
  const o = { mrDmg: 0, min: 0, max: 0 };
  for (const ab of [1, 17, 8]) {
    const t = spellAbil(sp, ab);
    if (t >= 0) {
      o.mrDmg = ab === 17 ? 1 : 0;
      if (t > 0) {
        o.min = t;
        o.max = t;
      } else {
        o.min = spellDamage(D, n, 'min', lvl, true);
        o.max = spellDamage(D, n, 'max', lvl, true);
      }
    }
  }
  return o;
}

/** PopulateMonsterDataToAttackSim. `ward` carries what the wearer negates or is immune to. */
export function mobSetup(D: HuntData, mob: HuntMonster, ward: HuntWard | null): HuntFoeSetup {
  const stock = isStock(D);
  const negated = (n: number): boolean => !!ward && ward.neg.has(n);
  const poisonFree = (n: number): boolean => {
    const sp = D.spells[n];
    return !!ward && ward.poisonImmune && !!sp && (sp.at === 6 || hasAbility(sp.ab, 19));
  };
  // DEVIATION: Explorer does not read Items.NegateSpell or a race's poison immunity.
  const kept = (n: number): boolean => negated(n) || poisonFree(n);
  const atk: HuntFoeBlow[] = [];
  for (let x = 0; x < ATTACKS; x++) {
    const a = mob.att[x];
    const none: HuntFoeBlow = {
      type: 0,
      energy: 0,
      chance: 0,
      min: 0,
      max: 0,
      success: 0,
      resist: 0,
      spellType: SPELL_TYPE_NONE,
      dur: 0,
      mrDmg: 0,
      hsMin: 0,
      hsMax: 0,
      hsType: SPELL_TYPE_NONE,
      name: ''
    };
    if (!a) {
      atk.push(none);
      continue;
    }
    const o = { ...none, type: a.t, energy: a.en, chance: a.pct, name: a.name };
    atk.push(o);
    if (a.t === 2) {
      const sp = D.spells[a.acc];
      if (!sp) continue;
      // Stock will not cast a whole-room spell from an attack slot unless it is damage-MR (ability 17).
      if (
        stock &&
        sp.tg === 12 &&
        spellDuration(D, a.acc, a.max, true) === 0 &&
        spellAbil(sp, 1) > -1
      ) {
        o.energy = 0;
        continue;
      }
      o.resist = sp.res;
      o.spellType = sp.at;
      o.dur = spellDuration(D, a.acc, a.max, true);
      Object.assign(o, castFigures(D, sp, a.acc, a.max));
      o.success = a.min;
      if (kept(a.acc)) {
        o.min = 0;
        o.max = 0;
        o.dur = 0;
      }
    } else {
      o.min = vbRound(a.min + mob.bd);
      o.max = vbRound(a.max + mob.bd);
      o.success = vbRound(a.acc + mob.ba);
      if (a.hs > 0) {
        const sp = D.spells[a.hs];
        if (!sp) continue;
        o.resist = sp.res;
        o.hsType = sp.at;
        o.dur = spellDuration(D, a.hs, 0, false);
        if (spellAbil(sp, 1) >= 0 || spellAbil(sp, 17) >= 0) {
          o.mrDmg = spellAbil(sp, 1) >= 0 ? 0 : 1;
          o.hsMin = spellDamage(D, a.hs, 'min', 0, false);
          o.hsMax = spellDamage(D, a.hs, 'max', 0, false);
        }
        if (kept(a.hs)) {
          o.hsMin = 0;
          o.hsMax = 0;
          o.dur = 0;
        }
      }
    }
  }
  const btw: HuntFoeBetweenCast[] = [];
  for (let x = 0; x < ATTACKS; x++) {
    const m = mob.mid[x];
    const none: HuntFoeBetweenCast = {
      chance: 0,
      min: 0,
      max: 0,
      dur: 0,
      resist: 0,
      mrDmg: 0,
      spellType: SPELL_TYPE_NONE
    };
    const sp = m ? D.spells[m.s] : undefined;
    if (!m || !sp) {
      btw.push(none);
      continue;
    }
    const cast = {
      ...none,
      spellType: sp.at,
      resist: sp.res,
      chance: m.pct,
      dur: spellDuration(D, m.s, m.lvl, true),
      ...castFigures(D, sp, m.s, m.lvl)
    };
    btw.push(kept(m.s) ? { ...cast, min: 0, max: 0, dur: 0 } : cast);
  }
  return { atk, btw, energy: mob.en };
}

/** A lasting spell that is running on the character: rounds left, where in its three-round tick, and its damage. */
interface Running {
  left: number;
  ticks: number;
  val: number;
}

const idle = (): Running => ({ left: 0, ticks: 0, val: 0 });

function stop(run: Running): void {
  run.left = 0;
  run.ticks = 0;
  run.val = 0;
}

/** The tick a spell lands at the top of a round, every third round it runs. */
function topTick(run: Running): number {
  if (!(run.left > 0 && run.ticks === 3)) return 0;
  const dmg = run.val;
  run.left--;
  if (run.left < 1) stop(run);
  return dmg;
}

/** The tick a running spell lands as the round ends. */
function endTick(run: Running): number {
  if (!(run.left > 0)) return 0;
  const dmg = run.val;
  run.left--;
  run.ticks = run.ticks >= 3 ? 1 : run.ticks + 1;
  if (run.left < 1) stop(run);
  return dmg;
}

/** One setup's runs, by everything about the defence and the run that its rolls read. */
type SimRuns = Map<string, HuntFoeDamage>;

/**
 * Average damage a round over `rounds` simulated ones. The random stream is
 * seeded by the caller, so two gear sets face the same rolls, and two that
 * meet them alike share the run in `runs`.
 */
export function runSim(
  setup: HuntFoeSetup,
  def: HuntDefence,
  rounds: number,
  seed: number,
  runs?: SimRuns
): HuntFoeDamage {
  const rnd = mulberry32(seed);
  const roll = (lo: number, hi: number): number => fix((hi - lo + 1) * rnd() + lo);
  const { atk, btw } = setup;
  if (rounds < 1 || setup.energy < 1) return { avg: 0, phys: 0, spell: 0, max: 0 };
  const nothing =
    atk.every((a) => !(a.min > 0 || a.max > 0 || a.hsMin > 0 || a.hsMax > 0)) &&
    btw.every((b) => !(b.min > 0 || b.max > 0));
  if (nothing) return { avg: 0, phys: 0, spell: 0, max: 0 };
  const stock = def.stock;
  const HIT_MIN = def.hitMin == null ? (stock ? STOCK_HIT_MIN : GMUD_HIT_MIN) : def.hitMin;
  const HIT_CAP = stock ? STOCK_HIT_CAP : GMUD_HIT_CAP;
  const acTotal = def.ac + def.prev;
  const res = def.res;
  const mrIn = def.mr > 0 ? def.mr : 50;
  const anti = def.antiMagic;
  const resisted = (type: number): boolean => {
    if ((type === 1 && anti) || type === 2) {
      const r = roll(1, 100);
      return r <= Math.min(mrIn, 196) / 2;
    }
    return false;
  };
  const mrReduce = (dmg: number): number => {
    const mr = Math.min(mrIn, 150);
    const pct = !anti
      ? mr < 50
        ? vbRound((mr - 50) / 100, 2)
        : vbRound((mr - 50) / 200, 2)
      : vbRound(mr / 200, 2);
    return dmg - dmg * pct;
  };
  // DEVIATION: Explorer leaves the last elemental reduction in place for the next attack; here it is per attack.
  const elemental = (dmg: number, type: number): number => {
    const pct =
      type === 0
        ? res.col
        : type === 1
          ? res.fir
          : type === 2
            ? res.sto
            : type === 3
              ? res.lit
              : type === 5
                ? res.wat
                : 0;
    return pct > 0 ? vbRound(dmg - dmg * (pct / 100)) : dmg;
  };
  // The hit chance of each melee attack is fixed for the run.
  const hitChance = (a: HuntFoeBlow): number => {
    if (a.type === 2) return a.success;
    let c: number;
    if (acTotal > 0)
      c =
        a.success !== 0
          ? vbRound(1 - (acTotal * acTotal) / 100 / ((a.success * a.success) / 140), 2) * 100
          : 0;
    else c = HIT_CAP;
    if (c < HIT_MIN) c = HIT_MIN;
    if (c > HIT_CAP) c = HIT_CAP;
    return c;
  };
  const dodgeChance = (a: HuntFoeBlow): number => {
    if (a.type === 2 || !(def.dodge > 0) || a.success < 8) return 0;
    if (stock) return Math.min(STOCK_DODGE_CAP, fix((def.dodge * 10) / (a.success / 8)));
    const accTemp = (a.success * a.success) / 14 / 10;
    let d = vbRound((def.dodge * def.dodge) / accTemp);
    if (d > GMUD_DODGE_SOFTCAP)
      d = vbRound(GMUD_DODGE_SOFTCAP + gmudDiminishing(d - GMUD_DODGE_SOFTCAP, 4));
    if (d > GMUD_DODGE_CAP) d = GMUD_DODGE_CAP;
    return d;
  };
  // Slot x of the attacks and slot x of the between-round spells tick together.
  const slots = atk.map((a, x) => ({
    a,
    adj: hitChance(a),
    dodge: dodgeChance(a),
    aRun: idle(),
    b: btw[x],
    bRun: idle()
  }));
  // Every figure of the defence the rounds below read.
  const key = [
    seed,
    rounds,
    stock,
    anti,
    def.dr,
    mrIn,
    res.col,
    res.fir,
    res.sto,
    res.lit,
    res.wat,
    ...slots.flatMap((s) => [s.adj, s.dodge])
  ].join();
  const had = runs?.get(key);
  if (had) return had;

  let total = 0;
  let totalPhys = 0;
  let totalSpell = 0;
  let maxRound = 0;
  let energy = 0;
  const per = new Uint16Array(rounds); // what each round did, for the chance of dying

  for (let round = 1; round <= rounds; round++) {
    let roundDmg = 0;
    for (const s of slots) {
      const ticked = topTick(s.aRun) + topTick(s.bRun);
      roundDmg += ticked;
      total += ticked;
      totalSpell += ticked;
    }
    energy += setup.energy;
    nextRound: for (let attempt = 1; attempt <= 6; attempt++) {
      const pick = roll(1, 100);
      let lastType = 0;
      let lastEnergy = 0;
      for (const s of slots) {
        const a = s.a;
        const run = s.aRun;
        if (!(pick <= a.chance && a.type > 0)) continue;
        lastEnergy = a.energy;
        lastType = a.type;
        if (energy >= a.energy) {
          let hit = false;
          let wasResisted = false;
          let dmg = 0;
          let hs = 0;
          let skip = false;
          const r = roll(1, 100);
          if (r <= s.adj) {
            hit = true;
            if (s.dodge > 0) {
              const dr = roll(1, 100);
              if (dr <= s.dodge) hit = false;
            }
          }
          if (hit) {
            dmg = roll(a.min, a.max);
            if (a.type === 2) {
              if (a.mrDmg === 1 && dmg > 0) dmg = vbRound(mrReduce(dmg));
              if (a.spellType !== 4 && a.spellType !== 6) dmg = elemental(dmg, a.spellType);
              if (a.dur > 0) {
                if (run.left < 1 || run.val !== dmg) {
                  if (resisted(a.resist)) {
                    wasResisted = true;
                    hit = false;
                    dmg = 0;
                  } else {
                    run.left = a.dur;
                    run.ticks = 0;
                    run.val = dmg;
                    dmg = 0;
                  }
                } else skip = true; // the same lasting spell is already running: choose the next attack
              } else if (resisted(a.resist)) {
                wasResisted = true;
                hit = false;
                dmg = 0;
              }
            } else {
              dmg -= Math.min(def.dr, dmg);
              if (a.hsMin > 0 || a.hsMax > 0 || a.dur > 0) {
                let show = false;
                hs = vbRound(roll(a.hsMin, a.hsMax));
                if (a.mrDmg === 1 && hs > 0) hs = vbRound(mrReduce(hs));
                if (a.hsType !== 4 && a.hsType !== 6) hs = elemental(hs, a.hsType);
                if (a.dur > 0) {
                  if (run.left < 1 || run.val !== hs) {
                    if (!resisted(a.resist)) {
                      run.left = a.dur;
                      run.ticks = 0;
                      run.val = hs;
                    }
                    show = true;
                    hs = 0;
                  }
                } else {
                  if (resisted(a.resist)) hs = 0;
                  show = true;
                }
                if (!show) hs = 0;
              }
            }
            if (skip) continue;
            if (dmg <= 0) dmg = 0;
            if (hit) {
              roundDmg += dmg + hs;
              total += dmg + hs;
              totalSpell += hs;
              if (a.type === 2) totalSpell += dmg;
              else totalPhys += dmg;
              energy -= a.energy;
            }
          }
          if (!hit) {
            if (a.type === 2) {
              if (a.dur === 0 || wasResisted) energy -= vbRound(a.energy / 2);
            } else energy -= a.energy;
          }
        }
        break;
      }
      if (lastType === 1 && energy < lastEnergy) break nextRound;
    }
    // between rounds
    const pick = roll(1, 100);
    for (const s of slots) {
      const b = s.b;
      const run = s.bRun;
      if (!b) continue;
      let hit = false;
      let wasResisted = false;
      let applied = false;
      let dmg = 0;
      if (b.chance > 0 && pick <= b.chance) {
        dmg = roll(b.min, b.max);
        if (b.mrDmg === 1 && dmg > 0) dmg = vbRound(mrReduce(dmg));
        if (b.spellType !== 4 && b.spellType !== 6) dmg = elemental(dmg, b.spellType);
        if (b.dur > 0) {
          if (run.left < 1 || run.val !== dmg) {
            if (resisted(b.resist)) {
              wasResisted = true;
              dmg = 0;
            } else {
              run.left = b.dur;
              run.ticks = 0;
              run.val = dmg;
              applied = true;
              dmg = 0;
            }
          }
        } else if (resisted(b.resist)) {
          wasResisted = true;
          dmg = 0;
        } else hit = true;
      }
      if (applied || wasResisted) break;
      if (hit) {
        roundDmg += dmg;
        total += dmg;
        totalSpell += dmg;
        break;
      }
    }
    for (const s of slots) {
      const ticked = endTick(s.aRun) + endTick(s.bRun);
      roundDmg += ticked;
      total += ticked;
      totalSpell += ticked;
    }
    if (roundDmg > maxRound) maxRound = roundDmg;
    per[round - 1] = Math.min(65535, Math.round(roundDmg));
  }
  const made: HuntFoeDamage = {
    avg: total / rounds,
    phys: totalPhys / rounds,
    spell: totalSpell / rounds,
    max: maxRound,
    per
  };
  runs?.set(key, made);
  return made;
}

/**
 * Monsters set up and simulated, for whoever scores many gear sets against the same ones: most changes of
 * gear leave most monsters hitting as they did. Belongs to one realm's data and is dropped with the search.
 */
export type HuntFoeSims = Map<string, { readonly setup: HuntFoeSetup; readonly runs: SimRuns }>;

/** The monster set up against what the wearer keeps off, made once for each mix of its spells kept off. */
function setupIn(
  sims: HuntFoeSims,
  D: HuntData,
  mob: HuntMonster,
  ward: HuntWard
): { readonly setup: HuntFoeSetup; readonly runs: SimRuns } {
  const cast = [...mob.att.flatMap((a) => (a ? [a.acc, a.hs] : [])), ...mob.mid.map((m) => m?.s)];
  const key = [mob.n, ward.poisonImmune, ...cast.filter((n) => n && ward.neg.has(n))].join();
  const had = sims.get(key);
  if (had) return had;
  const made = { setup: mobSetup(D, mob, ward), runs: new Map<string, HuntFoeDamage>() };
  sims.set(key, made);
  return made;
}

/** What one monster does to this sheet a round. */
export function mobDamage(
  D: HuntData,
  sheet: HuntSheet,
  mob: HuntMonster,
  rounds: number,
  sims: HuntFoeSims = new Map()
): HuntFoeDamage {
  // DEVIATION: Explorer adds Prot. Evil to AC against every monster; the game applies it against evil ones.
  const def: HuntDefence = {
    ac: sheet.ac,
    dr: sheet.dr,
    mr: sheet.mr,
    dodge: sheet.dodge,
    prev: isEvil(mob) ? sheet.prev : 0,
    res: sheet.res,
    hitMin: sheet.hitMin,
    antiMagic: false,
    stock: isStock(D)
  };
  const { setup, runs } = setupIn(sims, D, mob, sheet);
  return runSim(setup, def, rounds, 0x9e3779b9 ^ (mob.n * 2654435761), runs);
}
