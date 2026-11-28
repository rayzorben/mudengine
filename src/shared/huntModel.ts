/**
 * How long a kill takes and what an hour at a lair comes to: MMUD Explorer's
 * CalcCombatRounds (modMMudFunc.bas), IsMobKillable (modMain.bas) and
 * ceph_ModelD (modExpPerHour.bas). Where this leaves Explorer on purpose is
 * marked DEVIATION, as in the planner's sim.js it is ported from.
 */
import {
  GMUD_MOB_HPREGEN_ROUNDS,
  REFILL_WAIT_MINUTES,
  SEC_PER_REGEN_TICK,
  SEC_PER_REST_TICK,
  SEC_PER_ROUND,
  STOCK_MOB_HPREGEN_ROUNDS
} from './huntData';
import { ceilFix, fix, normCdf, roundUpHalf, smoothStep, vbRound } from './huntMath';

const DEFAULT_CV = 0.3;

/**
 * Whole rounds a monster lasts, on average, when it has `x` rounds' worth of hits and a round's damage
 * spreads by `cv` (standard deviation over mean). DEVIATION: Explorer rounds x up to the next half.
 * Blows land on the server's 5 second round, so a monster left with a few hits lives a whole round more.
 * Festus, 2026-11-20: 18,719 kills, 10,889 of them 5 s after the one before and 4,739 of them 10 s after.
 */
function expectedRounds(x: number, cv: number): number {
  if (!(x > 0)) return 0;
  const c = cv > 0 ? cv : DEFAULT_CV;
  if (x > 15) return x + 0.5 * (1 + c * c);
  let n = 1;
  for (let k = 1; k < 60; k++) {
    const pr = normCdf((x - k) / (c * Math.sqrt(k)));
    n += pr;
    if (k > x && pr < 1e-4) break;
  }
  return n;
}

/** Explorer's seconds a monster to engage it, which a first look at a lair still counts. */
export const ENGAGE_SECONDS_A_MONSTER = 1.5;

/**
 * Seconds of walking that do not fit in the wait for the next round. DEVIATION: Explorer adds the whole walk
 * and 1.5 s a monster to the fight. The first swing in a room lands on the next round whatever happened in
 * the 5 s before it, so a walk shorter than that costs nothing. Steps vary around the lair's average.
 */
export function walkPastRound(steps: number, secPerStep: number): number {
  if (!(steps > 0) || !(secPerStep > 0)) return 0;
  const extra = (n: number): number =>
    Math.max(0, Math.ceil((n * secPerStep) / SEC_PER_ROUND - 1e-9) - 1) * SEC_PER_ROUND;
  if (steps < 1) return extra(steps);
  const lam = steps - 1;
  let pk = Math.exp(-lam);
  let sum = 0;
  let cum = 0;
  for (let k = 0; k < 400; k++) {
    sum += pk * extra(1 + k);
    cum += pk;
    if (cum > 0.9999) break;
    pk = (pk * lam) / (k + 1);
  }
  return cum > 0 ? sum / cum : extra(steps);
}

/** A stock monster gets its hits back every 18 rounds, a GreaterMUD one every 6. */
const regenRoundsFor = (stock: boolean): number =>
  stock ? STOCK_MOB_HPREGEN_ROUNDS : GMUD_MOB_HPREGEN_ROUNDS;

/** Rounds' worth of hits a monster has once the hits it gets back in a long fight are added. */
function withRegen(
  damageOut: number,
  mobHealth: number,
  mobHPRegen: number,
  halves: number,
  ratio: number,
  regenRounds: number
): number {
  if (!(mobHPRegen > 0 && halves >= regenRounds * 0.9)) return ratio;
  let n = 1;
  while ((halves - n * regenRounds) / regenRounds >= 0.9) n++;
  return vbRound((mobHealth + n * mobHPRegen) / damageOut, 2);
}

/**
 * Rounds a kill takes on the clock: Explorer's count (calcCombatRounds) with its half-round rule replaced by
 * the average of whole rounds. Damage taken and the death fights keep Explorer's count, which they were
 * checked against in the logs.
 */
export function calcTimeRounds(
  damageOut: number,
  mobHealth: number,
  mobHPRegen: number,
  surprise: number,
  cv: number,
  stock: boolean
): number {
  if (!(damageOut > 0) || !(mobHealth > 1)) return 0;
  const first = vbRound(mobHealth / damageOut, 2);
  const ratio = withRegen(
    damageOut,
    mobHealth,
    mobHPRegen,
    roundUpHalf(first),
    first,
    regenRoundsFor(stock)
  );
  let rounds = expectedRounds(ratio, cv);
  if (surprise > 0)
    rounds = Math.min(
      rounds,
      surprise >= mobHealth ? 1 : 1 + expectedRounds((mobHealth - surprise) / damageOut, cv)
    );
  return Math.max(1, rounds);
}

/** Rounds to kill one monster. `firstRound` is the opening round's damage, `surprise` an opening backstab's. */
export function calcCombatRounds(
  damageOut: number,
  mobHealth: number,
  mobHPRegen: number,
  firstRound: number,
  surprise: number,
  stock: boolean
): number {
  const regenRounds = regenRoundsFor(stock);
  let rtk = 0;
  const hp = mobHealth;
  if (damageOut > 0 && mobHealth > 1) {
    rtk = roundUpHalf(vbRound(hp / damageOut, 2));
    rtk = withRegen(damageOut, mobHealth, mobHPRegen, rtk, rtk, regenRounds);
    if (rtk === 1 && firstRound >= 0 && firstRound < damageOut && firstRound < hp) {
      const pct = (hp - firstRound) / (damageOut - firstRound);
      if (pct >= 0.5) rtk = 1.5;
    }
  }
  if (surprise > 0 && mobHealth > 1 && rtk > 0) {
    // The opening backstab is credited as the rounds it saves, thinned where the monster heals fast.
    const normal = roundUpHalf(hp / Math.max(1, damageOut));
    const withSurprise = roundUpHalf(1 + Math.max(0, hp - surprise) / Math.max(1, damageOut));
    const delta = normal - withSurprise;
    if (delta !== 0) {
      const ratio = mobHPRegen / regenRounds / Math.max(1, damageOut);
      const atten = 1 - 0.45 * smoothStep(0, 0.6, ratio);
      rtk = Math.max(1, rtk - delta * atten);
    }
  }
  if (rtk > 0 && rtk < 1) rtk = 1;
  return rtk;
}

export function isMobKillable(
  charDmg: number,
  charHP: number,
  mobDmg: number,
  mobHP: number,
  charHPRegen: number
): boolean {
  if (charDmg <= 0 && mobHP > 0) return false;
  if (mobHP < 1) return true;
  charDmg *= 1.25;
  let rtk = mobHP / charDmg;
  if (rtk < 1) rtk = 1;
  if (rtk > 720) return false;
  mobDmg *= 0.75;
  if (mobDmg <= 0) return true;
  const total = charHPRegen > 0 ? fix(charHP + (charHP / mobDmg) * (charHPRegen / 3 / 6)) : charHP;
  return total / mobDmg >= rtk;
}

/** What a lair is priced from. */
export interface HuntPaceInput {
  /** Exp a lair pays. */
  readonly exp: number;
  /** Minutes a room takes to refill, and how many rooms there are to go round. */
  readonly regen: number;
  readonly totalLairs: number;
  readonly numMobs: number;
  /** Rounds to kill one monster by Explorer's count, and on the clock. */
  readonly rtk: number;
  readonly rtt: number;
  readonly charDmg: number;
  readonly charHP: number;
  readonly charHPRegen: number;
  /** Damage a round the lair's monsters do, as the lair averages it. */
  readonly mobDmg: number;
  readonly mobHP: number;
  /** Hits healed a round, taken off what comes in. */
  readonly threshold: number;
  readonly avgWalk: number;
  readonly walkSpeed: number;
  /** Mana a round: the attack spell's, and what is spent beside it. */
  readonly spellCost: number;
  readonly overhead: number;
  readonly charMana: number;
  readonly mpRegen: number;
  readonly mpRest: number;
  readonly meditate: boolean;
  readonly medRate: number;
  readonly restFrom: number;
  readonly restTo: number;
  /** A spell that hits the whole room: the lair is cleared in one monster's rounds, all of them standing. */
  readonly area?: boolean;
  /** Hits a point of mana buys back, where the character heals as needed. */
  readonly healPerMana?: number;
  /** One monster's damage a round, in place of what `mobDmg` works out to. */
  readonly perMobDmg?: number;
  /** Hits lost on the way to the fight, from monsters dragged along. */
  readonly extraHpLost?: number;
  /** Someone else heals what is lost. */
  readonly healed?: boolean;
  /** Mana spent each lair besides the rounds' own. */
  readonly extraMana?: number;
}

/** An hour at a lair. */
export interface HuntPace {
  readonly expPerHour: number;
  readonly lairsPerHour: number;
  /** Lairs an hour the rooms refill; Infinity where that is not known. */
  readonly supply: number;
  /** Rounds to clear a lair, and to kill one monster. */
  readonly rtc: number;
  readonly rtk: number;
  readonly hpLost: number;
  readonly perMobDmg: number;
  readonly mpSpent: number;
  readonly healedByMana: number;
  /** Shares of the hour: fighting, walking, resting for hits, resting for mana, and looking for a full room. */
  readonly attack: number;
  readonly move: number;
  readonly rest: number;
  readonly mana: number;
  readonly roam: number;
  /** Seconds a lair, and their parts. */
  readonly cycle: number;
  readonly attackSecs: number;
  readonly moveSecs: number;
  readonly restPerLair: number;
  readonly medPerLair: number;
  readonly overhead: number;
}

/**
 * modExpPerHour.bas ceph_ModelD with all four knobs at 1; null where one lair costs more mana than there is.
 * Mana: `spellCost` is spent every round of the fight and `overhead` with it; passive mana comes each 30 s,
 * and resting brings `mpRest` each 30 s (or Explorer's meditate rate each 10 s at half strength for those who meditate).
 */
export function modelD(p: HuntPaceInput): HuntPace | null {
  const nNumMobs = p.numMobs <= 0 ? 1 : p.numMobs;
  const walkSpeed = p.walkSpeed <= 0 ? 1 : p.walkSpeed;
  let rtk = p.rtk;
  if (rtk <= 0 && p.charDmg > 0 && p.mobHP > 0) {
    rtk = p.mobHP / nNumMobs / p.charDmg;
    if (rtk > 1) rtk = roundUpHalf(rtk);
  }
  if (rtk < 1) rtk = 1;
  // DEVIATION: Explorer clears a room with an area spell one monster at a time, as it does with a sword.
  let rtc = p.area ? rtk : rtk * nNumMobs;
  if (rtc < 1) rtc = 1;
  const rtt = p.rtt > 0 ? Math.max(1, p.rtt) : rtk;
  const attackSecs = Math.max(1, p.area ? rtt : rtt * nNumMobs) * SEC_PER_ROUND;
  let perMobDmg = p.mobDmg;
  if (nNumMobs > 1) perMobDmg *= (nNumMobs + 1) / (2 * nNumMobs);
  if (p.rtk > 1) perMobDmg /= p.rtk;
  if (p.perMobDmg != null) perMobDmg = p.perMobDmg;
  if (perMobDmg < 0) perMobDmg = 0;
  let hpLost = p.extraHpLost || 0;
  const roundsCeil = Math.max(1, ceilFix(rtc));
  for (let r = 1; r <= roundsCeil; r++) {
    let alive = p.area ? nNumMobs : nNumMobs - Math.floor((r - 1) / rtk);
    if (alive < 1) alive = 1;
    let incoming = alive * perMobDmg - p.threshold;
    if (incoming < 0) incoming = 0;
    if (r === roundsCeil) {
      let frac = rtc - (roundsCeil - 1);
      if (frac <= 0) frac = 1;
      if (frac > 1) frac = 1;
      incoming *= frac;
    }
    hpLost += incoming;
  }
  const perRoundMana = Math.max(0, (p.spellCost || 0) + (p.overhead || 0));
  const moveSecs = walkPastRound(Math.max(0, p.avgWalk), walkSpeed);
  const passiveHP = vbRound(p.charHPRegen) / 3 / SEC_PER_REGEN_TICK;
  // Healing as needed. Not in Explorer, which takes a fixed heal a round. What a lair costs in hits, past
  // what trickles back on its own, is bought back with the heal spell and paid for in mana, and nobody
  // sits down to rest for it. Rayzor's client healed 789 times in 4.5 hours and rested 17 seconds.
  const hpRaw = hpLost;
  let extraMana = p.extraMana || 0;
  if (p.healPerMana !== undefined && p.healPerMana > 0) {
    extraMana += Math.max(0, hpLost - passiveHP * (attackSecs + moveSecs)) / p.healPerMana;
    hpLost = 0;
  } else if (p.healed) hpLost = 0;
  const mpSpent = perRoundMana * rtc + extraMana;
  // Meditating as each fight ends brings one tick at once (Rayzor: +14 at "You are now meditating", 447
  // times for 447 lairs, on top of 23 each 30 seconds).
  const medBonus = p.meditate ? p.medRate || 0 : 0;
  // DEVIATION: Model D adds the passive tick on top of the resting tick. A level 9 mage timed on Paradigm
  // (Cretin, 2026-11-21: 20 to 71 hits in 116 s, 29 to 71 in 90 s) came back at 0.45 a second, which is the
  // resting tick alone (9 each 20 s); with the passive tick added it would be 0.55.
  const restHP = vbRound(p.charHPRegen) / SEC_PER_REST_TICK;
  const passiveMP = (p.mpRegen || 0) / SEC_PER_REGEN_TICK;
  const medMP = p.meditate
    ? 0.5 * ((p.medRate || 0) / 10) + passiveMP
    : Math.max(passiveMP, (p.mpRest || 0) / SEC_PER_REGEN_TICK);
  const HPmax = p.charHP;
  const MPmax = p.charMana || 0;
  const useHP = HPmax > 0 && hpLost > 0;
  const useMP = mpSpent > 0;
  if (useMP && (MPmax <= 0 || mpSpent > MPmax)) return null;
  let restPerLair = 0;
  let medPerLair = 0;
  if (useHP || useMP) {
    const thHP = (p.restFrom || 0.75) * HPmax;
    const tgHP = (p.restTo || 0.9) * HPmax;
    const thMP = 0.25 * MPmax;
    const tgMP = 0.9 * MPmax;
    let hp = HPmax;
    let mp = MPmax;
    let lairs = 0;
    for (let k = 1; k <= 200; k++) {
      if (moveSecs > 0) {
        hp = Math.min(HPmax, hp + passiveHP * moveSecs);
        mp = Math.min(MPmax, mp + passiveMP * moveSecs);
      }
      if (useHP) hp = Math.max(0, Math.min(HPmax, hp - hpLost + passiveHP * attackSecs));
      if (useMP)
        mp = Math.max(0, Math.min(MPmax, mp - mpSpent + passiveMP * attackSecs + medBonus));
      lairs++;
      if (useHP && hp <= thHP) break;
      // Model D stops at a quarter of the pool. A pool that cannot pay for the next lair stops there too.
      if (useMP && (mp <= thMP || mp < mpSpent)) break;
    }
    let rest = 0;
    let med = 0;
    if (useHP && hp < tgHP && restHP > 0) {
      rest = Math.max(0, (tgHP - hp) / restHP);
      mp = Math.min(MPmax, mp + passiveMP * rest);
    }
    if (useMP && mp < tgMP) {
      if (medMP <= 0) return null;
      med = Math.max(0, (tgMP - mp) / medMP);
    }
    restPerLair = rest / lairs;
    medPerLair = med / lairs;
    // DEVIATION: Model D prices one stretch that starts from full hits and full mana and rests back to 90%,
    // so the top tenth is never paid for. Over hours every lair's loss has to come back before the next, and
    // that is the least the rest can be. Cretin's pixies: 82 s this way, 96 s in steady state, 95 s in his log.
    const active = attackSecs + moveSecs;
    const steadyRest = useHP && restHP > 0 ? Math.max(0, hpLost - passiveHP * active) / restHP : 0;
    if (steadyRest > restPerLair) restPerLair = steadyRest;
    const steadyMed =
      useMP && medMP > 0
        ? Math.max(0, mpSpent - medBonus - passiveMP * (active + restPerLair)) / medMP
        : 0;
    if (steadyMed > medPerLair) medPerLair = steadyMed;
  }
  // Model D trims the rest on brutal fights, on the idea that players fight on in a lower band of hits.
  // DEVIATION: a character that loses more than two fifths of its hits a lair has no lower band to fight in.
  // The same mage lost 44 of 78 a pixie and rested back to 72 before every one.
  if (HPmax > 0 && restPerLair > 0 && hpLost / HPmax <= 0.4)
    restPerLair *= 1 - 0.35 * smoothStep(0.25, 0.5, hpLost / HPmax);
  const rec = restPerLair + medPerLair;
  const overhead = 0; // Explorer's 1.5 s a monster to engage: it falls inside the wait for the round (walkPastRound)
  const cycle = attackSecs + moveSecs + rec + overhead;
  if (cycle <= 0) return null;
  let lairsPerHour = 3600 / cycle;
  let supply = Infinity;
  if (p.totalLairs > 0 && p.regen > 0) {
    supply = p.totalLairs * (60 / (p.regen + REFILL_WAIT_MINUTES));
    if (supply > 0 && lairsPerHour > supply) lairsPerHour = supply;
  }
  const attackPH = (attackSecs + overhead) * lairsPerHour;
  const movePH = moveSecs * lairsPerHour;
  const restPH = restPerLair * lairsPerHour;
  const medPH = medPerLair * lairsPerHour;
  const roamPH = Math.max(0, 3600 - (attackPH + movePH + restPH + medPH));
  const used = attackPH + movePH + restPH + medPH + roamPH;
  return {
    expPerHour: p.exp * lairsPerHour,
    lairsPerHour,
    supply,
    rtc,
    rtk,
    hpLost: hpRaw,
    perMobDmg,
    mpSpent,
    healedByMana: extraMana,
    attack: attackPH / used,
    move: movePH / used,
    rest: restPH / used,
    mana: medPH / used,
    roam: roamPH / used,
    cycle,
    attackSecs,
    moveSecs,
    restPerLair,
    medPerLair,
    overhead
  };
}
