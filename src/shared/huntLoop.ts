/**
 * A whole MegaMUD loop priced from its lair groups. Not in MMUD Explorer; the
 * rules are the planner's sim.js's, each taken from play as the notes on
 * `loopResult` say.
 */
import {
  SEC_PER_REGEN_TICK,
  SEC_PER_REST_TICK,
  isStock,
  type HuntData,
  type HuntLair,
  type HuntLoop,
  REFILL_NET_MINUTES,
  REFILL_WAIT_MINUTES
} from './huntData';
import type { HuntLairPaced, HuntLairReason, HuntLairResult } from './huntLair';
import { vbRound } from './huntMath';
import { walkPastRound } from './huntModel';
import type { HuntPartyPaced, HuntPartyResult } from './huntParty';
import type { HuntRisk } from './huntRisk';
import type { HuntSheet } from './huntSheet';

/** A lair group as it was priced, for one character or for a party. */
export type HuntPricedLair = HuntLairResult | HuntPartyResult;

/** Rooms of a lair group that refill together. */
export interface HuntRefillClass {
  /** The part of the group's rooms. */
  readonly share: number;
  /** Seconds a room takes to come back. */
  readonly refill: number;
  /** How many monsters such a room holds against the group's average. */
  readonly weight: number;
}

/** A lair group the loop walks and fights. */
export interface HuntLoopPart {
  readonly r: HuntLairPaced | HuntPartyPaced;
  readonly lair: HuntLair;
  /** Fights a lap: the group's rooms on the loop, over the rooms one pull takes. */
  readonly n: number;
  readonly refill: number;
  readonly classes: readonly HuntRefillClass[];
}

/** The first lair group on the loop that cannot be fought. */
export interface HuntLoopBlock {
  readonly lair: HuntLair;
  readonly reason: HuntLairReason;
  readonly risk?: HuntRisk;
}

/** A loop none of whose lair groups pays. */
export interface HuntLoopIdle {
  readonly loop: HuntLoop;
  readonly expPerHour: 0;
  readonly blocked: HuntLoopBlock | null;
  readonly parts: readonly HuntLoopPart[];
}

export interface HuntLoopLap extends Omit<HuntLoopIdle, 'expPerHour'> {
  readonly expPerHour: number;
  /** Seconds a lap, and its shares: walking, fighting, resting for hits, resting for mana. */
  readonly lap: number;
  readonly walk: number;
  readonly attack: number;
  readonly rest: number;
  readonly mana: number;
  readonly expPerLap: number;
  readonly lairsPerLap: number;
  readonly hpLost: number;
  readonly deathsPerHour: number;
}

export type HuntLoopResult = HuntLoopIdle | HuntLoopLap;

/**
 * The rooms of a lair group by their own refill. The database lists a group's delays and its room sizes
 * apart, so they are paired in order: the slowest rooms are taken to be the largest (Lagoon, Reef: ten rooms
 * of one coral lobster on a delay of 2, one room of three on a delay of 5).
 */
function refillClasses(lair: HuntLair, refill: number): HuntRefillClass[] {
  const whole = [{ share: 1, refill, weight: 1 }];
  if (!lair.delays || lair.delays.length < 2 || !lair.maxes) return whole;
  const spread = (pairs: readonly (readonly [number, number])[]): number[] => {
    const out: number[] = [];
    for (const [v, c] of pairs) for (let i = 0; i < c; i++) out.push(v);
    return out.sort((a, b) => a - b);
  };
  const ds = spread(lair.delays);
  const ms = spread(lair.maxes);
  if (!ds.length || ds.length !== ms.length) return whole;
  const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
  if (!(mean > 0)) return whole;
  const out: { delay: number; rooms: number; mobs: number }[] = [];
  ds.forEach((delay, i) => {
    let c = out[out.length - 1];
    if (!c || c.delay !== delay) {
      c = { delay, rooms: 0, mobs: 0 };
      out.push(c);
    }
    c.rooms++;
    c.mobs += ms[i] ?? 0;
  });
  return out.map((c) => ({
    share: c.rooms / ds.length,
    refill: (c.delay - REFILL_NET_MINUTES) * 60,
    weight: c.mobs / c.rooms / mean
  }));
}

/**
 * A whole MegaMUD loop: every lair room it walks is fought as that lair group is priced, the walk is its
 * recorded steps, and rest and mana are paid for the lap as a whole.
 * DEVIATION (not in Explorer): a room is full or empty when the lap reaches it. A room that takes longer to
 * refill than the lap pays once every so many whole laps, the fewest that cover its refill, and each room
 * goes by its own delay. Bemir on Ocean: Coral Lobsters (2026-11-26): a lap of about 58 s against a 90 s
 * refill finds each room full every second lap; he reported 700k an hour where a share of a kill a lap gave
 * 829k. The lap is solved from every room full downward, which is how a character arrives. Stock rooms fill
 * one monster a delay, so there a part of a delay is still worth that part.
 * `by` maps a lair group to how it was priced for this sheet.
 */
export function loopResult(
  D: HuntData,
  sheet: HuntSheet,
  loop: HuntLoop,
  by: ReadonlyMap<string, HuntPricedLair>,
  lairOf: (g: string) => HuntLair | undefined
): HuntLoopResult {
  const parts: HuntLoopPart[] = [];
  const stock = isStock(D);
  let blocked: HuntLoopBlock | null = null;
  for (const g of Object.keys(loop.groups)) {
    const r = by.get(g);
    const lair = lairOf(g);
    if (!r || !lair) continue;
    if (!('cycle' in r) || !(r.expPerHour > 0)) {
      blocked = blocked || { lair, reason: r.reason, risk: 'risk' in r ? r.risk : undefined };
      continue;
    }
    const pulled = 'drag' in r ? r.drag : undefined;
    const rooms = pulled ? pulled.rooms : 1;
    const refill = (r.regen + REFILL_WAIT_MINUTES) * 60;
    parts.push({
      r,
      lair,
      n: (loop.groups[g] ?? 0) / rooms,
      refill,
      classes: stock || pulled ? [{ share: 1, refill, weight: 1 }] : refillClasses(lair, refill)
    });
  }
  if (!parts.length) return { loop, expPerHour: 0, blocked, parts };
  const walkSecs = loop.steps * sheet.walkSpeed;
  const passiveHP = vbRound(sheet.hpRegen) / 3 / SEC_PER_REGEN_TICK;
  const restHP = vbRound(sheet.hpRegen) / SEC_PER_REST_TICK;
  const passiveMP = (sheet.mpRegen || 0) / SEC_PER_REGEN_TICK;
  const medMP = sheet.meditate
    ? 0.5 * ((sheet.medRate || 0) / 10) + passiveMP
    : Math.max(passiveMP, (sheet.mpRest || 0) / SEC_PER_REGEN_TICK);
  let lap = walkSecs;
  let out: HuntLoopResult = { loop, expPerHour: 0, blocked, parts };
  for (let pass = 0; pass < (stock ? 6 : 12); pass++) {
    let fight = 0;
    let hp = 0;
    let mp = 0;
    let exp = 0;
    let lairs = 0;
    let deaths = 0;
    let held = 0;
    for (const p of parts)
      for (const c of p.classes) {
        const full = stock
          ? Math.min(1, lap / c.refill)
          : pass === 0
            ? 1
            : 1 / Math.max(1, Math.ceil(c.refill / lap));
        const rooms = p.n * c.share * full;
        // `n` is these rooms counted in lairs of the group's average size; `rooms` is what is walked to.
        const n = rooms * c.weight;
        if (p.r.method === 'party') {
          // A party's rest and mana wait belong to whichever member needs longest, with the party's healing shared
          // out, so they are taken from the lair as priced and not worked out again from the lead's own hits.
          held += n * (3600 / p.r.lairsPerHour) * ((p.r.rest || 0) + (p.r.mana || 0));
          fight += n * (3600 / p.r.lairsPerHour) * (p.r.attack || 0);
        } else {
          fight += n * (p.r.attackSecs + p.r.overhead);
          hp += n * p.r.hpLost;
          mp += n * (p.r.mpSpent || 0);
        }
        exp += (n * p.r.expPerHour) / p.r.lairsPerHour;
        lairs += rooms;
        // Deaths for each lair fought, own rooms and walk-ins together, as that lair group is priced.
        if (p.r.risk && p.r.lairsPerHour > 0)
          deaths += (n * p.r.risk.deathsPerHour) / p.r.lairsPerHour;
      }
    // Walking between two lairs fought overlaps the wait for the round, as it does for a lair on its own.
    const walked =
      lairs > 0 ? lairs * walkPastRound(loop.steps / lairs, sheet.walkSpeed) : walkSecs;
    const active = walked + fight;
    const rest = restHP > 0 ? Math.max(0, hp - passiveHP * active) / restHP : 0;
    const med =
      mp > 0 ? (medMP > 0 ? Math.max(0, mp - passiveMP * (active + rest)) / medMP : Infinity) : 0;
    const next = active + rest + med + held;
    const timed = next > 0 && isFinite(next);
    out = {
      loop,
      parts,
      blocked,
      lap: next,
      walk: walked / next,
      attack: fight / next,
      rest: (rest + held) / next,
      mana: med / next,
      expPerLap: exp,
      lairsPerLap: lairs,
      hpLost: hp,
      deathsPerHour: timed ? (deaths * 3600) / next : 0,
      expPerHour: timed ? (exp * 3600) / next : 0
    };
    if ((stock || pass > 0) && Math.abs(next - lap) < 0.5) break;
    lap = next;
  }
  return out;
}
