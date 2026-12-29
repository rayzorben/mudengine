/**
 * How often a lair kills. Not in MMUD Explorer, whose only test is
 * isMobKillable on a group's averages; the fights are replayed from each
 * monster's simulated rounds, as the planner's sim.js does it. See the notes
 * on `fightDeaths` and `riskOf` for the play each rule was taken from.
 */
import type { HuntData, HuntLair, HuntMonster } from './huntData';
import { mulberry32, seedOf, type HuntRandom } from './huntMath';

// Cretin (level 9 mage, 78 hits, 2026-11-21) rested to 76 hits and was killed in three rounds by a bloodbear
// that had walked into the pixie rooms from the Ironwood Forest group five rooms away: 33, 32 and 34 damage
// against a monster of 235 hits that his 52 a round needed five rounds for. No rest setting changes that fight.
// Of 77 fights on that loop, 5 were with monsters of the neighbouring group.
const WANDER_SHARE = 0.065;
/** A monster the character cannot hurt is fought, or fled from, about this many rounds. */
export const NO_KILL_ROUNDS = 12;
const LAIR_TRIALS = 800;
const WANDER_TRIALS = 400;

/** One monster in a fight: what it did each simulated round, the rounds it lasts, and its chance to follow. */
export interface HuntFighter {
  readonly per: Uint16Array | undefined;
  readonly rtk: number;
  readonly fol: number;
}

/** A monster's Follow% as a chance. */
export const followChance = (mob: Pick<HuntMonster, 'fol'>): number =>
  Math.min(100, Math.max(0, mob.fol || 0)) / 100;

/**
 * The share of fights that end with the character at no hits. A fight starts at `hp0`, the fewest hits the
 * rest setting lets a fight start with. Each monster hits as its simulated rounds did, from a random place
 * in them, until the round it dies; in that round it lands its blow half the time.
 * Under `fleeAt` hits the character stops attacking and walks out. Each monster still standing comes along with
 * its Follow% and lands another round, room after room, until none follows (Cretin, 2026-11-21: ran from a
 * bloodbear at 23 hits and lost it; ran at 12 hits, it followed, and its next blow killed him).
 */
export function fightDeaths(
  seed: number,
  trials: number,
  room: (rnd: HuntRandom) => readonly HuntFighter[],
  hp0: number,
  heal: number,
  pTarget: number,
  area: boolean,
  fleeAt: number
): number {
  const rnd = mulberry32(seed);
  let dead = 0;
  for (let t = 0; t < trials; t++) {
    let end = 0;
    let last = 0;
    const mobs = room(rnd).map((m) => {
      end = area ? m.rtk : end + m.rtk;
      const ends = Math.max(1, Math.ceil(end));
      if (ends > last) last = ends;
      return { per: m.per, fol: m.fol, ends, off: m.per ? Math.floor(rnd() * m.per.length) : 0 };
    });
    let hp = hp0;
    for (let r = 1; r <= last && hp > 0; r++) {
      let inc = 0;
      for (const m of mobs) {
        if (!m.per || r > m.ends) continue;
        if (r === m.ends && rnd() < 0.5) continue;
        if (pTarget < 1 && rnd() >= pTarget) continue;
        inc += m.per[(m.off + r) % m.per.length] ?? 0;
      }
      if (inc > heal) hp -= inc - heal;
      if (hp > 0 && hp < fleeAt) {
        let chasing = mobs.filter((m) => m.per && r < m.ends);
        for (let step = 1; step <= 20 && hp > 0 && chasing.length; step++) {
          chasing = chasing.filter((m) => rnd() < (m.fol || 0));
          let hit = 0;
          for (const m of chasing)
            if (m.per && !(pTarget < 1 && rnd() >= pTarget))
              hit += m.per[(m.off + r + step) % m.per.length] ?? 0;
          if (hit > heal) hp -= hit - heal;
        }
        break;
      }
    }
    if (hp <= 0) dead++;
  }
  return dead / trials;
}

/** Walk-in fights already replayed, by the monster's simulated rounds: dropped when those are. */
const walkIns = new WeakMap<Uint16Array, Map<string, number>>();

/** The chance a fight with one monster that walked in kills. `seedText` names the monster, so it meets the same rolls for every gear set. */
export function walkInDeaths(
  seedText: string,
  fighter: HuntFighter,
  hp0: number,
  heal: number,
  pTarget: number,
  fleeAt: number
): number {
  const { per, rtk, fol } = fighter;
  if (!per) return 0;
  let kept = walkIns.get(per);
  if (!kept) walkIns.set(per, (kept = new Map()));
  // A lone monster is met for whole rounds, so only their count is read.
  const key = [seedText, Math.ceil(rtk), fol, hp0, heal, pTarget, fleeAt].join('|');
  const had = kept.get(key);
  if (had !== undefined) return had;
  const alone = [fighter];
  const p = fightDeaths(
    seedOf(seedText),
    WANDER_TRIALS,
    () => alone,
    hp0,
    heal,
    pTarget,
    false,
    fleeAt
  );
  kept.set(key, p);
  return p;
}

/** A monster of a neighbouring lair group that kills often enough to name. */
export interface HuntWalkIn {
  readonly n: number;
  readonly name: string;
  /** The chance a fight with it alone kills. */
  readonly p: number;
  /** The lair group it walks in from. */
  readonly from: string;
}

export interface HuntRisk {
  /** Hits a fight starts with. */
  readonly hp0: number;
  /** The chance one of the lair's own rooms kills, and one walk-in. */
  readonly perLair: number;
  readonly wanderP: number;
  readonly walkIn: readonly HuntWalkIn[];
  /** Deaths an hour: from the lair's own rooms, from walk-ins, and both. */
  readonly own: number;
  readonly wander: number;
  readonly deathsPerHour: number;
  /** In a party: the member the figures are for. */
  readonly who?: string;
}

/** What `riskOf` reads off a lair's row for one monster. */
export interface HuntRiskRow {
  readonly mob: HuntMonster;
  readonly rtk: number;
  readonly share: number;
}

export interface HuntRiskInput<R extends HuntRiskRow> {
  readonly hp0: number;
  readonly heal: number;
  /** The chance a monster's round is aimed at this character. */
  readonly pTarget: number;
  readonly fleeAt: number;
  readonly numMobs: number;
  readonly area: boolean;
  readonly lairsPerHour: number;
  /** What the row's monster did to this character each simulated round. */
  perOf(row: R): Uint16Array | undefined;
  /** Monster `n` met alone: its name and the chance that fight kills; null where the data has no such monster. */
  solo(n: number): { name: string; p: number } | null;
}

/**
 * Deaths an hour at a lair. The lair's own rooms are fought as they fill. On top of that a share of the fights
 * is with a monster that walked in from a lair group within six rooms, every monster on those groups' lists as
 * likely as another.
 */
export function riskOf<R extends HuntRiskRow>(
  D: HuntData,
  lair: HuntLair,
  rows: readonly R[],
  c: HuntRiskInput<R>
): HuntRisk {
  const fighters = rows
    .filter((r) => r.share > 0)
    .map((r) => ({
      per: c.perOf(r),
      rtk: r.rtk > 0 ? r.rtk : NO_KILL_ROUNDS,
      share: r.share,
      fol: followChance(r.mob)
    }));
  const whole = Math.floor(c.numMobs);
  const frac = c.numMobs - whole;
  const room = (rnd: HuntRandom): HuntFighter[] => {
    const n = Math.max(1, whole + (rnd() < frac ? 1 : 0));
    const out: HuntFighter[] = [];
    for (let i = 0; i < n; i++) {
      // Each monster of the room is drawn by its share of the lair's spawns; the last takes what is left.
      let x = rnd();
      let k = 0;
      let pick = fighters[0];
      while (pick && k < fighters.length - 1 && x >= pick.share) {
        x -= pick.share;
        k++;
        pick = fighters[k];
      }
      if (pick) out.push(pick);
    }
    return out;
  };
  const perLair = fighters.length
    ? fightDeaths(
        seedOf(lair.g),
        LAIR_TRIALS,
        room,
        c.hp0,
        c.heal,
        c.pTarget,
        c.area,
        c.fleeAt || 0
      )
    : 0;
  const own = new Set(lair.mobs);
  const seen = new Map<number, HuntWalkIn>();
  let sum = 0;
  let groups = 0;
  for (const [i] of lair.near || []) {
    const nl = D.lairs[i];
    if (!nl || !nl.mobs.length) continue;
    groups++;
    for (const n of nl.mobs) {
      if (own.has(n)) continue;
      const w = c.solo(n);
      if (!w) continue;
      sum += w.p / nl.mobs.length;
      if (!seen.has(n)) seen.set(n, { n, name: w.name, p: w.p, from: nl.name });
    }
  }
  const wanderP = groups ? sum / groups : 0;
  const fights = c.lairsPerHour * c.numMobs;
  return {
    hp0: c.hp0,
    perLair,
    wanderP,
    walkIn: [...seen.values()]
      .filter((w) => w.p >= 0.01)
      .sort((a, b) => b.p - a.p)
      .slice(0, 5),
    own: c.lairsPerHour * perLair,
    wander: fights * WANDER_SHARE * wanderP,
    deathsPerHour: c.lairsPerHour * perLair + fights * WANDER_SHARE * wanderP
  };
}

/** What a lair's risk does to its price. */
export type HuntRiskVerdict =
  | { readonly risk: HuntRisk }
  | {
      readonly risk: HuntRisk;
      readonly reason: 'deadly';
      readonly expPerHour: 0;
      /** What the lair would have paid. */
      readonly wouldPay: number;
    };

/** A lair that kills more often than the character allows pays nothing, and keeps what it would have paid. */
export function refuseDeadly(
  expPerHour: number,
  risk: HuntRisk,
  maxDeaths: number
): HuntRiskVerdict {
  if (risk.deathsPerHour > (maxDeaths > 0 ? maxDeaths : 0.1))
    return { risk, wouldPay: expPerHour, expPerHour: 0, reason: 'deadly' };
  return { risk };
}
