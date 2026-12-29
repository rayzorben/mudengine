/**
 * One lair group priced for one sheet: MMUD Explorer's GetLairInfo and
 * GetLairAveragesFromLocs (modMMudDatabase.bas) over the fight model, tried
 * with each way of attacking. Where this leaves Explorer on purpose is marked
 * DEVIATION, as in the planner's sim.js it is ported from.
 */
import { damageOutput, methodsFor, surpriseOutput, type HuntDamageOut } from './huntAttack';
import {
  HUNT_USUAL,
  isSpellMethod,
  type HuntAttackChoice,
  type HuntCharacter,
  type HuntGear,
  type HuntMethod
} from './huntCharacter';
import {
  SEC_PER_ROUND,
  index,
  isStock,
  type HuntData,
  type HuntLair,
  type HuntMonster,
  REFILL_CREDIT_MINUTES
} from './huntData';
import { mobDamage, type HuntFoeDamage, type HuntFoeSims } from './huntFoe';
import { finish, vbRound } from './huntMath';
import {
  calcCombatRounds,
  calcTimeRounds,
  isMobKillable,
  modelD,
  type HuntPace,
  type HuntPaceInput
} from './huntModel';
import {
  NO_KILL_ROUNDS,
  followChance,
  refuseDeadly,
  riskOf,
  walkInDeaths,
  type HuntRisk
} from './huntRisk';
import { buildSheet, type HuntSheet } from './huntSheet';

/** The options a lair is priced with. */
export interface HuntOpts {
  /** Rounds each monster is simulated for. */
  readonly rounds: number;
  /** The ways of attacking that are tried; the one that pays most at a lair is kept. */
  readonly methods: readonly HuntMethod[];
  /** A backstab opens each fight. */
  readonly backstab: boolean;
  readonly drag: boolean;
  /** Most monsters dragged into one fight. */
  readonly dragMax: number;
  /** Deaths an hour past which a lair is refused. */
  readonly maxDeaths: number;
  /** Share of hits to run at, 0 for never. */
  readonly flee: number;
}

/** What one monster does to a sheet and what each way of attacking does to it, so a sheet is priced once a monster. */
export interface HuntFoeEntry {
  readonly mob: HuntMonster;
  readonly dmg: HuntFoeDamage;
  readonly exp: number;
  readonly outs: Map<HuntMethod, HuntDamageOut>;
  surprise: number | null;
}

/** Monster number to its entry. A cache belongs to one sheet and one count of rounds. */
export interface HuntFoeCache {
  readonly entries: Map<number, HuntFoeEntry>;
  /** The simulated rounds the entries are made from, which many sheets may share. */
  readonly sims: HuntFoeSims;
}

export const foeCache = (sims: HuntFoeSims = new Map()): HuntFoeCache => ({
  entries: new Map(),
  sims
});

export function foeEntry(
  cache: HuntFoeCache,
  D: HuntData,
  sheet: HuntSheet,
  mob: HuntMonster,
  rounds: number
): HuntFoeEntry {
  const had = cache.entries.get(mob.n);
  if (had) return had;
  const made: HuntFoeEntry = {
    mob,
    dmg: mobDamage(D, sheet, mob, rounds, cache.sims),
    exp: mob.exp * (mob.xm || 1),
    outs: new Map(),
    surprise: null
  };
  cache.entries.set(mob.n, made);
  return made;
}

export function outFor(
  entry: HuntFoeEntry,
  D: HuntData,
  sheet: HuntSheet,
  method: HuntMethod
): HuntDamageOut {
  const had = entry.outs.get(method);
  if (had) return had;
  const made = damageOutput(D, sheet, entry.mob, method);
  entry.outs.set(method, made);
  return made;
}

export function surpriseFor(entry: HuntFoeEntry, D: HuntData, sheet: HuntSheet): number {
  if (entry.surprise == null) entry.surprise = surpriseOutput(D, sheet, entry.mob);
  return entry.surprise;
}

/** One monster of a lair as one method fights it. */
export interface HuntLairRow {
  readonly mob: HuntMonster;
  readonly dmg: HuntFoeDamage;
  readonly exp: number;
  readonly out: HuntDamageOut;
  /** Rounds to kill by Explorer's count, and on the clock. */
  readonly rtk: number;
  readonly rtt: number;
  /** Its share of the lair's spawns. */
  readonly share: number;
  readonly surprise: number;
}

/** A lair group as it stands, before anyone fights it. */
export interface HuntLairShape {
  readonly lair: HuntLair;
  readonly avgExp: number;
  readonly avgHP: number;
  readonly avgDmg: number;
  /** Monsters a room holds when it is entered. */
  readonly numMobs: number;
  /** Share of the spawn places that are filled, under 1 where every monster is limited in number. */
  readonly fill: number;
  readonly liveRooms: number;
  readonly regen: number;
  readonly expPerLair: number;
  readonly hpPerLair: number;
}

export type HuntLairReason =
  '' | 'immune' | 'no damage' | 'too dangerous' | 'out of mana' | 'deadly';

/** A pull of monsters walked from room to room and killed together. */
export interface HuntDrag {
  readonly rooms: number;
  readonly mobs: number;
  /** Hits lost on the walk. */
  readonly walkLoss: number;
  readonly follow: number;
}

/** A lair that was not priced; `reason` says why. */
export interface HuntLairUnpaced extends HuntLairShape {
  readonly rows: readonly HuntLairRow[];
  /** Monsters with a real share of the spawns that the method cannot touch, and that it does not hurt. */
  readonly immune: number;
  readonly unhurt: number;
  readonly dmgOut: number;
  readonly firstOut: number;
  readonly rtk: number;
  readonly method: HuntMethod;
  readonly area: boolean;
  readonly manaRound: number;
  readonly expPerHour: number;
  readonly reason: HuntLairReason;
}

/** A lair with its hour worked out. One refused as deadly pays nothing and keeps `wouldPay`. */
export interface HuntLairPaced extends HuntLairUnpaced, HuntPace {
  readonly drag?: HuntDrag;
  readonly risk?: HuntRisk;
  readonly wouldPay?: number;
}

export type HuntLairResult = HuntLairUnpaced | HuntLairPaced;

/** Rooms walked between lairs: the covering MegaMUD loop's figure where there is one, else the database's. */
export const walkOf = (lair: HuntLair): number => (lair.lw > 0 ? lair.lw : lair.walk);

/** The ways of attacking that are tried, and whether a backstab opens. */
export function optsFor(
  D: HuntData,
  char: HuntCharacter,
  sheet: HuntSheet,
  base?: { readonly attack?: HuntAttackChoice; readonly rounds?: number }
): HuntOpts {
  const want = base?.attack || char.attack || 'auto';
  const all = methodsFor(D, sheet, char);
  let methods: HuntMethod[] =
    want === 'auto'
      ? all
      : want === 'weapon'
        ? all.filter((m) => m === 'attack' || m === 'bash' || m === 'smash')
        : want === 'spells'
          ? all.filter(isSpellMethod)
          : all.includes(want)
            ? [want]
            : [];
  if (!methods.length) methods = all.length ? all : ['attack'];
  return {
    rounds: base?.rounds || 1500,
    methods,
    backstab: char.backstab && (sheet.classStealth || sheet.raceStealth),
    drag: char.drag,
    dragMax: char.dragMax || HUNT_USUAL.dragMax,
    maxDeaths: 1 / Math.max(0.5, char.deathHours || HUNT_USUAL.deathHours),
    flee: Math.min(0.9, Math.max(0, char.fleeAt) / 100)
  };
}

/** A monster's place in a lair: its entry and its share of the spawns. */
interface Spawn {
  readonly c: HuntFoeEntry;
  readonly share: number;
}

/**
 * DEVIATION: Explorer gives every monster on the list an equal share of the spawns. A monster the realm
 * limits in number (Monsters.GameLimit) cannot fill more of the group's spawn places than its limit, so its
 * share is capped there and the unlimited monsters take the rest. A group of only limited monsters stands
 * partly empty.
 */
function spawnsOf(
  lair: HuntLair,
  entries: readonly HuntFoeEntry[]
): { live: Spawn[]; fill: number; alive: number } {
  let slots = 0;
  for (const [max, count] of lair.maxes) slots += max * count;
  const equal = slots / entries.length;
  const anyFree = entries.some((r) => !(r.mob.lim > 0));
  let capped = 0;
  let freeCount = 0;
  const limited = entries.map((c) => {
    const lim = c.mob.lim > 0;
    const held = lim ? Math.min(equal, c.mob.lim) : 0;
    if (lim) capped += held;
    else freeCount++;
    return { c, lim, held };
  });
  let alive = 0;
  const standing = limited.map((l) => {
    const n = l.lim ? l.held : (slots - capped) / freeCount;
    alive += n;
    return { c: l.c, n };
  });
  const fill = anyFree ? 1 : Math.min(1, alive / slots);
  return {
    live: standing.map((l) => ({ c: l.c, share: alive > 0 ? l.n / alive : 0 })),
    fill,
    alive
  };
}

/** Where the rooms refill slower than either attack clears them, both pay the same: the one that spends less of the hour fighting and resting is the one to use. */
function better(a: HuntLairResult, b: HuntLairResult): boolean {
  if (a.expPerHour > b.expPerHour) return true;
  if (a.expPerHour !== b.expPerHour) return false;
  if (a.expPerHour === 0) {
    const aWould = ('wouldPay' in a && a.wouldPay) || 0;
    const bWould = ('wouldPay' in b && b.wouldPay) || 0;
    return aWould > bWould || (!(bWould > 0) && a.dmgOut > b.dmgOut);
  }
  return 'cycle' in a && 'cycle' in b && a.cycle < b.cycle;
}

/** A price before the lair's risk is taken off it. */
export type HuntUnrisked = Pick<HuntLairUnpaced, 'expPerHour' | 'dmgOut' | 'avgDmg'>;

/**
 * Whether a price is worth taking the risk off. The risk replays hundreds of fights and only ever refuses a
 * lair, so a caller the price already fails is given the price as it stands.
 */
export type HuntWorthRisk = (most: HuntUnrisked) => boolean;

/** What one method makes of a lair; `risked` takes the risk off, absent once it is off or where nothing is paid. */
interface MethodPrice {
  readonly res: HuntLairResult;
  readonly risked?: () => HuntLairResult;
}

/**
 * The method that pays most once its risk is off. A refusal only lowers a price, so a best that stands its own
 * risk is the best of all, and the others' fights are never replayed.
 */
function bestMethod(
  tried: readonly MethodPrice[],
  worth: HuntWorthRisk | undefined
): HuntLairResult | null {
  const prices = [...tried];
  for (;;) {
    let at = 0;
    prices.forEach((price, i) => {
      const best = prices[at];
      if (best && better(price.res, best.res)) at = i;
    });
    const best = prices[at];
    if (!best) return null;
    if (!best.risked) return best.res;
    // The most any method could come to: this exp, with the most damage out of them all.
    const dmgOut = Math.max(...prices.map((price) => price.res.dmgOut));
    if (worth && !worth({ ...best.res, dmgOut })) return best.res;
    prices[at] = { res: best.risked() };
  }
}

/** `found` is how many monsters a room holds when it is entered; 0 takes the room's maximum. */
function lairResultAt(
  D: HuntData,
  sheet: HuntSheet,
  lair: HuntLair,
  opts: HuntOpts,
  cache: HuntFoeCache,
  found: number,
  worth?: HuntWorthRisk
): HuntLairResult | null {
  const ix = index(D);
  const stock = isStock(D);
  const rounds = opts.rounds || 1500;
  const methods: readonly HuntMethod[] = opts.methods.length ? opts.methods : ['attack'];
  const entries: HuntFoeEntry[] = [];
  for (const n of lair.mobs) {
    const mob = ix.mob.get(n);
    if (mob) entries.push(foeEntry(cache, D, sheet, mob, rounds));
  }
  if (!entries.length) return null;
  const { live, fill, alive } = spawnsOf(lair, entries);
  const mean = (f: (l: Spawn) => number): number => live.reduce((s, l) => s + f(l) * l.share, 0);
  const avgExp = mean((l) => l.c.exp);
  const avgHP = mean((l) => l.c.mob.hp);
  const avgDmg = mean((l) => l.c.dmg.avg);
  let rooms = 0;
  let sumN = 0;
  for (const [max0, count] of lair.maxes) {
    rooms += count;
    sumN += max0 * fill * count;
  }
  let maxes = lair.maxes;
  if (found > 0 && sumN / rooms > found) {
    sumN = found * rooms;
    maxes = [[found / fill, rooms]];
  }
  // Unrounded: the rounds and the exp of a room come from one count of monsters (Festus,
  // Vaulted Chamber, 2026-12-19: 11 monsters over 7 rooms were timed as 1.6 and paid as 1.571).
  const numMobs = Math.max(1, sumN / rooms);
  const liveRooms = fill < 1 ? Math.max(1, Math.min(lair.n, alive / numMobs)) : lair.n;
  const expPerLair = vbRound((avgExp * sumN) / rooms);
  const hpPerLair = vbRound((avgHP * sumN) / rooms);
  const common: HuntLairShape = {
    lair,
    avgExp,
    avgHP,
    avgDmg,
    numMobs,
    fill,
    liveRooms,
    regen: stock ? lair.delay * (found > 0 ? numMobs : 1) : lair.delay - REFILL_CREDIT_MINUTES,
    expPerLair,
    hpPerLair
  };

  const tried: MethodPrice[] = [];
  for (const method of methods) {
    const spell = isSpellMethod(method);
    const rows: HuntLairRow[] = live.map((l) => {
      const c = l.c;
      const out = outFor(c, D, sheet, method);
      const sur = opts.backstab && !spell ? surpriseFor(c, D, sheet) : 0;
      const rtk =
        out.immune || out.avg <= 0
          ? 0
          : calcCombatRounds(out.avg, c.mob.hp, c.mob.hpr, out.first, sur, stock);
      const rtt =
        rtk > 0 ? calcTimeRounds(out.avg, c.mob.hp, c.mob.hpr, sur, out.cv ?? 0, stock) : 0;
      return { mob: c.mob, dmg: c.dmg, exp: c.exp, out, rtk, rtt, share: l.share, surprise: sur };
    });
    const counted = rows.filter((r) => r.share > 0.02);
    const immune = counted.filter((r) => r.out.immune).length;
    const unhurt = counted.filter((r) => !r.out.immune && r.out.avg <= 0).length;
    const wm = (f: (r: HuntLairRow) => number): number =>
      rows.reduce((s, r) => s + f(r) * r.share, 0);
    const dmgOut = wm((r) => r.out.avg);
    const firstOut = wm((r) => r.out.first);
    const rtk = immune || unhurt ? 0 : wm((r) => r.rtk || 0);
    const rtt = wm((r) => r.rtt || 0);
    const area = spell && !!rows[0]?.out.area;
    const manaRound = spell ? wm((r) => r.out.mana || 0) : 0;
    // GetLairAveragesFromLocs: every room of the group is priced with its own maximum, then averaged.
    let sumDmgLair = 0;
    for (const [max0, count] of maxes) {
      const max = Math.max(1, max0 * fill);
      let dl = avgDmg;
      if (rtk > 1) dl = vbRound(dl * rtk, 1);
      if (max > 1 && dl > 0) dl = vbRound(dl / ((max + 1) / (2 * max)), 1);
      sumDmgLair += dl * count;
    }
    const dmgLair = vbRound(sumDmgLair / rooms);
    let reason: HuntLairReason = '';
    let paced: (HuntPace & { readonly drag?: HuntDrag }) | null = null;
    if (immune || unhurt || rtk <= 0) reason = immune ? 'immune' : 'no damage';
    else if (!isMobKillable(dmgOut, sheet.hp, dmgLair, hpPerLair, sheet.hpRegen))
      reason = 'too dangerous';
    else {
      const fight: HuntPaceInput = {
        exp: expPerLair,
        regen: common.regen,
        numMobs,
        totalLairs: liveRooms,
        rtk,
        rtt,
        charDmg: dmgOut,
        charHP: sheet.hp,
        charHPRegen: sheet.hpRegen,
        mobDmg: dmgLair,
        mobHP: hpPerLair,
        threshold: sheet.heal,
        avgWalk: walkOf(lair),
        walkSpeed: sheet.walkSpeed,
        spellCost: manaRound,
        overhead: sheet.healMana,
        charMana: sheet.maxMana,
        mpRegen: sheet.mpRegen,
        mpRest: sheet.mpRest,
        meditate: sheet.meditate,
        medRate: sheet.medRate,
        area,
        restFrom: sheet.restFrom,
        restTo: sheet.restTo,
        healPerMana: sheet.healPerMana
      };
      paced = modelD(fight);
      if (!paced) reason = 'out of mana';
      // Dragging: walk from lair room to lair room without attacking so the monsters follow, then cast a
      // whole-room spell once they are together. Not in Explorer. Each hop a monster follows with its Follow%
      // (once for every room walked), the followers hit all the way, and one cast then pays for all of them.
      if (area && opts.drag) {
        const follow = wm((r) => Math.max(0, Math.min(100, r.mob.fol || 0))) / 100;
        const q = Math.pow(follow, Math.max(1, lair.walk));
        const hopRounds = (Math.max(1, lair.walk) * sheet.walkSpeed) / SEC_PER_ROUND;
        const cap = Math.max(1, opts.dragMax || HUNT_USUAL.dragMax);
        let present = numMobs;
        let walkLoss = 0;
        for (let k = 2; k <= 12 && q > 0.05; k++) {
          const followers = present * q;
          walkLoss += Math.max(0, followers * avgDmg - sheet.heal) * hopRounds;
          present = Math.min(cap, followers + numMobs);
          const dd = modelD({
            ...fight,
            exp: vbRound(avgExp * present),
            numMobs: present,
            totalLairs: liveRooms / k,
            mobDmg: 0,
            perMobDmg: avgDmg,
            extraHpLost: walkLoss,
            mobHP: avgHP * present,
            avgWalk: lair.walk * k,
            area: true
          });
          // One pull has to be survived without a rest in the middle of it.
          if (!dd || dd.hpLost > sheet.hp * 0.8) break;
          if (dd.expPerHour > (paced ? paced.expPerHour : 0))
            paced = { ...dd, drag: { rooms: k, mobs: present, walkLoss, follow } };
          if (present >= cap) break;
        }
      }
    }
    const unpaced: HuntLairUnpaced = {
      rows,
      immune,
      unhurt,
      dmgOut,
      firstOut,
      rtk,
      method,
      area,
      manaRound,
      expPerHour: 0,
      reason,
      ...common
    };
    if (!paced) {
      tried.push({ res: unpaced });
      continue;
    }
    const priced: HuntLairPaced = { ...unpaced, ...paced };
    if (!(priced.expPerHour > 0)) {
      tried.push({ res: priced });
      continue;
    }
    const pulled = paced.drag;
    tried.push({
      res: priced,
      risked: () => {
        const hp0 = Math.max(1, sheet.restFrom * sheet.hp - (pulled ? pulled.walkLoss : 0));
        const heal = sheet.heal || 0;
        const fleeAt = (opts.flee || 0) * sheet.hp;
        const risk = riskOf(D, lair, rows, {
          hp0,
          heal,
          pTarget: 1,
          fleeAt,
          numMobs: pulled ? pulled.mobs : numMobs,
          area,
          lairsPerHour: priced.lairsPerHour,
          perOf: (r) => r.dmg.per,
          solo: (n) => {
            const mob = ix.mob.get(n);
            if (!mob) return null;
            const c = foeEntry(cache, D, sheet, mob, rounds);
            const out = outFor(c, D, sheet, method);
            const rk =
              out.immune || out.avg <= 0
                ? NO_KILL_ROUNDS
                : calcCombatRounds(out.avg, mob.hp, mob.hpr, out.first, 0, stock);
            const alone = { per: c.dmg.per, rtk: rk, fol: followChance(mob) };
            return { name: mob.name, p: walkInDeaths('w' + n, alone, hp0, heal, 1, fleeAt) };
          }
        });
        return { ...priced, ...refuseDeadly(priced.expPerHour, risk, opts.maxDeaths) };
      }
    });
  }
  return bestMethod(tried, worth);
}

/**
 * One lair group for one sheet, by the method that pays the most exp an hour there. `cache` is the sheet's own;
 * without one each monster is simulated afresh.
 * `worth` is asked on GreaterMUD rules alone: a stock lair's risk settles how full its rooms are found.
 * DEVIATION: Explorer prices a group from its average AC, DR, dodge and health; this prices each monster on its
 * list and averages the rounds to kill, so a mixed group is not read as its average monster.
 */
export function lairResult(
  D: HuntData,
  sheet: HuntSheet,
  lair: HuntLair,
  opts: HuntOpts,
  cache?: HuntFoeCache,
  worth?: HuntWorthRisk
): HuntLairResult | null {
  if (!isStock(D)) return lairResultAt(D, sheet, lair, opts, cache ?? foeCache(), 0, worth);
  const own = cache ?? foeCache();
  const at = (found: number): HuntLairResult | null =>
    lairResultAt(D, sheet, lair, opts, own, found);
  // DEVIATION: Explorer fills every room to its maximum. On a stock server a room gets one monster back each
  // time its delay runs out, so a room that is hunted round and round holds one. Yang, 2026-11-22 and 23: of
  // 1,490 room listings in rooms the database gives a maximum of 3, 1,478 named one monster; the fuller ones
  // came after he had been away. A GreaterMUD realm fills the room at once (Soul on Paradigm: 1,514, 1,406
  // and 1,303 listings of one, two and three giant crabs). So the monsters found are the delays that pass
  // before the same room is entered again, at least one and at most the room's maximum.
  let found = 1;
  let r = at(found);
  for (let i = 0; i < 5 && r && 'cycle' in r && r.cycle > 0 && lair.delay > 0; i++) {
    const away = (r.liveRooms * r.cycle) / 60;
    const next = vbRound(away / lair.delay, 1);
    if (!(next > found + 0.05)) break;
    const fuller = at(next);
    if (!fuller || !(fuller.numMobs > r.numMobs)) break; // the rooms are already at their maximum
    found = next;
    r = fuller;
  }
  return r;
}

export interface HuntEvaluation<R> {
  readonly sheet: HuntSheet;
  readonly lairs: readonly R[];
  readonly opts: HuntOpts;
}

/**
 * Every lair group of the data, or those `lairFilter` keeps, priced for a character wearing `gear`, a lair
 * group a step, so whoever runs the steps can hand the thread back between two.
 */
export function* evaluating(
  D: HuntData,
  char: HuntCharacter,
  gear: HuntGear,
  opts?: { readonly attack?: HuntAttackChoice; readonly rounds?: number },
  lairFilter?: (lair: HuntLair) => boolean
): Generator<void, HuntEvaluation<HuntLairResult>> {
  const sheet = buildSheet(D, char, gear);
  const o = optsFor(D, char, sheet, opts);
  const cache = foeCache();
  const out: HuntLairResult[] = [];
  for (const lair of D.lairs) {
    if (lairFilter && !lairFilter(lair)) continue;
    const r = lairResult(D, sheet, lair, o, cache);
    if (r) out.push(r);
    yield;
  }
  return { sheet, lairs: out, opts: o };
}

/** `evaluating`, run to its end. */
export function evaluate(
  D: HuntData,
  char: HuntCharacter,
  gear: HuntGear,
  opts?: { readonly attack?: HuntAttackChoice; readonly rounds?: number },
  lairFilter?: (lair: HuntLair) => boolean
): HuntEvaluation<HuntLairResult> {
  return finish(evaluating(D, char, gear, opts, lairFilter));
}
