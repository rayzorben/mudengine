/**
 * A lair priced for a party. Not in MMUD Explorer, which takes a party as
 * hand-entered damage figures; the rules are the planner's sim.js's, each
 * taken from play as the notes on `partyLairResult` say.
 */
import { methodName, type HuntDamageOut } from './huntAttack';
import type { HuntCharacter, HuntGear, HuntMethod } from './huntCharacter';
import {
  SEC_PER_REGEN_TICK,
  SEC_PER_ROUND,
  index,
  isStock,
  type HuntData,
  type HuntLair,
  type HuntMonster
} from './huntData';
import type { HuntFoeSims } from './huntFoe';
import {
  foeCache,
  foeEntry,
  lairResult,
  optsFor,
  outFor,
  surpriseFor,
  walkOf,
  type HuntEvaluation,
  type HuntFoeCache,
  type HuntFoeEntry,
  type HuntLairShape,
  type HuntOpts,
  type HuntWorthRisk
} from './huntLair';
import { roundUpHalf, vbRound } from './huntMath';
import {
  calcCombatRounds,
  calcTimeRounds,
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

/** One of a party, with the cache its own sheet fills. */
export interface HuntMember {
  readonly name: string;
  readonly char: HuntCharacter;
  readonly sheet: HuntSheet;
  readonly opts: HuntOpts;
  readonly cache: HuntFoeCache;
}

/** One of a party as it is saved and asked about: who, and what it wears. */
export interface HuntMemberSpec {
  readonly name: string;
  readonly char: HuntCharacter;
  readonly gear: HuntGear;
}

/** A member ready to fight: its sheet in that gear, and the ways it attacks over `rounds`. */
export function memberOf(
  D: HuntData,
  spec: HuntMemberSpec,
  rounds: number,
  sims?: HuntFoeSims
): HuntMember {
  const sheet = buildSheet(D, spec.char, spec.gear);
  const opts = optsFor(D, spec.char, sheet, { rounds });
  return { name: spec.name, char: spec.char, sheet, opts, cache: foeCache(sims) };
}

/** A party, the first being the character whose share of the exp is shown. */
export type HuntParty = readonly [HuntMember, ...HuntMember[]];

/** One monster of a lair as the whole party fights it. */
export interface HuntPartyRow {
  readonly mob: HuntMonster;
  /** What it does a round to the front rank between them. */
  readonly dmg: { readonly avg: number; readonly spell: number; readonly max: number };
  readonly exp: number;
  /** The members' damage added up. */
  readonly out: {
    readonly avg: number;
    readonly first: number;
    readonly immune: boolean;
    readonly best: null;
    readonly cast: null;
  };
  readonly rtk: number;
  readonly share: number;
  readonly surprise: number;
}

export type HuntPartyReason = '' | 'immune' | 'too dangerous' | 'out of mana' | 'deadly';

/** A lair the party was not priced at; `reason` says why, and `limitedBy` which member it fails for. */
export interface HuntPartyUnpaced extends HuntLairShape {
  readonly rows: readonly HuntPartyRow[];
  readonly dmgOut: number;
  readonly firstOut: number;
  readonly rtk: number;
  readonly method: 'party';
  /** The members' names. */
  readonly party: readonly string[];
  readonly expPerHour: number;
  readonly reason: HuntPartyReason;
  readonly manaRound: number;
  readonly area: boolean;
  readonly limitedBy?: string;
}

/** A lair with the party's hour worked out, at the pace of whichever member needs longest. */
export interface HuntPartyPaced extends HuntPartyUnpaced, HuntPace {
  /** The whole party's exp an hour; `expPerHour` is one member's share. */
  readonly partyExpPerHour: number;
  readonly limitedBy: string;
  /** How each member attacks, as a line to read. */
  readonly methods: readonly string[];
  readonly risk?: HuntRisk;
  readonly wouldPay?: number;
}

export type HuntPartyResult = HuntPartyUnpaced | HuntPartyPaced;

/** What a member does to a monster in a round, by its best method or by the damage seen in play. */
type Best = Pick<HuntDamageOut, 'avg' | 'first' | 'mana' | 'immune'> & {
  readonly method?: HuntMethod | 'seen';
};

/** A member's running totals over a lair's monsters. */
interface Tally {
  readonly m: HuntMember;
  taken: number;
  mana: number;
  method: HuntMethod | 'seen' | '';
}

const entryOf = (D: HuntData, m: HuntMember, mob: HuntMonster): HuntFoeEntry =>
  foeEntry(m.cache, D, m.sheet, mob, m.opts.rounds);

function bestOf(D: HuntData, m: HuntMember, c: HuntFoeEntry): Best | null {
  if (m.char.seenDmg > 0)
    return {
      avg: m.char.seenDmg,
      first: m.char.seenDmg,
      mana: 0,
      immune: false,
      method: 'seen'
    };
  let best: HuntDamageOut | null = null;
  for (const method of m.opts.methods) {
    const o = outFor(c, D, m.sheet, method);
    if (!best || o.avg > best.avg) best = o;
  }
  return best;
}

const opens = (m: HuntMember): boolean => m.opts.backstab || m.char.seenBackstab > 0;

/**
 * A lair for a party.
 * - Every member attacks: the monster's rounds to kill come from their damage added up, and the first
 *   backstab opens the fight.
 * - A monster hits one front-rank member at a time, so what it does to each is shared between them
 *   (Rayzor and Brakkle at the Lava Tube, 2026-11-21: 9.1 and 6.5 a round, 15.6 together, for a monster
 *   the simulator gives about 15 against either).
 * - Healing spells go to whoever is hurt: the party's healing is shared out in proportion to the damage each
 *   member takes (over 4.5 hours Rayzor took 58% of the damage and 72% of the healing).
 * - The party moves at its slowest member's pace and rests for whoever needs longest.
 * - Exp is split evenly (a 1,500 exp salamander paid each of two 750).
 */
export function partyLairResult(
  D: HuntData,
  members: HuntParty,
  lair: HuntLair,
  worth?: HuntWorthRisk
): HuntPartyResult | null {
  const lead = members[0];
  const stock = isStock(D);
  // Only the lair's shape and its monsters are read, which the lead's own risk does not change.
  const shape = lairResult(D, lead.sheet, lair, lead.opts, lead.cache, () => false);
  if (!shape) return null;
  const front = members.filter((m) => !m.char.backRank);
  const F = Math.max(1, front.length);
  const partyHeal = members.reduce((a, m) => a + (m.sheet.heal || 0), 0);
  const per = members.map((m): Tally => ({ m, taken: 0, mana: 0, method: '' }));
  let dmgOut = 0;
  let firstOut = 0;
  let rtk = 0;
  let rtt = 0;
  let blocked: HuntPartyReason = '';
  const rows = shape.rows.map((row): HuntPartyRow => {
    let out = 0;
    let first = 0;
    let sur = 0;
    let surOut = 0;
    let immuneAll = true;
    for (const p of per) {
      const m = p.m;
      const c = entryOf(D, m, row.mob);
      const best = bestOf(D, m, c);
      if (best && !best.immune && best.avg > 0) {
        immuneAll = false;
        out += best.avg;
        first += best.first;
        p.mana += (best.mana || 0) * row.share;
        p.method = best.method ?? '';
      }
      if (opens(m)) {
        const s0 = m.char.seenBackstab > 0 ? m.char.seenBackstab : surpriseFor(c, D, m.sheet);
        if (s0 > sur) {
          sur = s0;
          surOut = best && !best.immune ? best.avg : 0;
        }
      }
      if (!m.char.backRank) p.taken += (c.dmg.avg / F) * row.share;
    }
    // In a party the backstab lands in the same round as the others' blows, and only the first monster of a
    // room is caught unaware (Brakkle at the Lava Tube: one "surprise" a room, the first salamander dead in
    // that round). Explorer's credit, which counts the backstab as a round of its own, is for one character.
    let r = 0;
    let tr = 0;
    if (!immuneAll && out > 0) {
      // Blows land on the round, so a monster left with a few hits lives to the next one: Explorer's
      // half-round rule holds for a party too (two salamanders took 18 seconds, 04:20:40 to 04:20:58).
      const plain = calcCombatRounds(out, row.mob.hp, row.mob.hpr, first, 0, stock);
      const plainTime = (): number => calcTimeRounds(out, row.mob.hp, row.mob.hpr, 0, 0, stock);
      if (sur > 0) {
        const opening = sur + Math.max(0, out - surOut);
        const left = row.mob.hp - sur - Math.max(0, out - surOut);
        const opened = left <= 0 ? 1 : 1 + roundUpHalf(left / out);
        const n = Math.max(1, shape.numMobs);
        r = (Math.min(plain, opened) + (n - 1) * plain) / n;
        tr =
          (calcTimeRounds(out, row.mob.hp, row.mob.hpr, opening, 0, stock) +
            (n - 1) * plainTime()) /
          n;
      } else {
        r = plain;
        tr = plainTime();
      }
    }
    if (!r && row.share > 0.02) blocked = 'immune';
    dmgOut += out * row.share;
    firstOut += first * row.share;
    rtk += r * row.share;
    rtt += tr * row.share;
    return {
      mob: row.mob,
      dmg: {
        avg: per.reduce(
          (a, p) => a + (!p.m.char.backRank ? entryOf(D, p.m, row.mob).dmg.avg / F : 0),
          0
        ),
        spell: 0,
        max: Math.max(...front.map((m) => entryOf(D, m, row.mob).dmg.max || 0))
      },
      exp: row.exp,
      out: { avg: vbRound(out), first, immune: immuneAll, best: null, cast: null },
      rtk: r,
      share: row.share,
      surprise: sur
    };
  });
  const base: HuntPartyUnpaced = {
    lair,
    rows,
    dmgOut,
    firstOut,
    rtk: blocked ? 0 : rtk,
    method: 'party',
    party: members.map((m) => m.name),
    avgExp: shape.avgExp,
    avgHP: shape.avgHP,
    avgDmg: per.reduce((a, p) => a + p.taken, 0),
    numMobs: shape.numMobs,
    fill: shape.fill,
    liveRooms: shape.liveRooms,
    regen: shape.regen,
    expPerLair: shape.expPerLair,
    hpPerLair: shape.hpPerLair,
    expPerHour: 0,
    reason: blocked,
    manaRound: 0,
    area: false
  };
  if (blocked || rtk <= 0) return base;
  const walkSpeed = Math.max(...members.map((m) => m.sheet.walkSpeed));
  const takenAll = per.reduce((a, p) => a + p.taken, 0);
  const healFor = (p: Tally): number => (takenAll > 0 ? (partyHeal * p.taken) / takenAll : 0);
  // A member who heals as needed buys back the whole party's lost hits with their own mana.
  const healer = per.find((p) => p.m.sheet.healPerMana > 0 && p.m.sheet.maxMana > 0);
  let healerMana = 0;
  if (healer) {
    const rtc0 = rtk * shape.numMobs;
    const secs = rtc0 * SEC_PER_ROUND + walkOf(lair) * walkSpeed;
    const lastRound = Math.ceil(rtc0);
    for (const p of per) {
      let lost = 0;
      for (let r = 1; r <= Math.max(1, lastRound); r++) {
        const alive = Math.max(1, shape.numMobs - Math.floor((r - 1) / rtk));
        lost +=
          Math.max(0, alive * p.taken - healFor(p)) *
          (r === lastRound ? Math.min(1, rtc0 - (lastRound - 1) || 1) : 1);
      }
      healerMana +=
        Math.max(0, lost - (vbRound(p.m.sheet.hpRegen) / 3 / SEC_PER_REGEN_TICK) * secs) /
        healer.m.sheet.healPerMana;
    }
  }
  const paceOf = (p: Tally): HuntPace | null => {
    const sh = p.m.sheet;
    const fight: HuntPaceInput = {
      healed: !!healer,
      extraMana: healer === p ? healerMana : 0,
      exp: shape.expPerLair,
      regen: shape.regen,
      numMobs: shape.numMobs,
      totalLairs: shape.liveRooms,
      rtk,
      rtt,
      charDmg: dmgOut,
      charHP: sh.hp,
      charHPRegen: sh.hpRegen,
      mobDmg: 0,
      perMobDmg: p.taken,
      mobHP: shape.hpPerLair,
      threshold: healFor(p),
      avgWalk: walkOf(lair),
      walkSpeed,
      spellCost: p.mana,
      overhead: sh.healMana,
      charMana: sh.maxMana,
      mpRegen: sh.mpRegen,
      mpRest: sh.mpRest,
      meditate: sh.meditate,
      medRate: sh.medRate,
      restFrom: sh.restFrom,
      restTo: sh.restTo
    };
    return modelD(fight);
  };
  let limit: { readonly d: HuntPace; readonly p: Tally } | null = null;
  for (const p of per) {
    const d = paceOf(p);
    if (!d) return { ...base, reason: 'out of mana', limitedBy: p.m.name };
    if (d.hpLost > p.m.sheet.hp * 0.9)
      return { ...base, reason: 'too dangerous', limitedBy: p.m.name };
    if (!limit || d.expPerHour < limit.d.expPerHour) limit = { d, p };
  }
  const mine = per[0];
  // A party is never empty, so one member's pace is always the limit.
  if (!limit || !mine) return base;
  const pace = limit.d;
  // The open character's share of the exp is shown, with what the lair costs that character.
  const own = paceOf(mine) || pace;
  const done: HuntPartyPaced = {
    ...base,
    ...pace,
    expPerHour: pace.expPerHour / members.length,
    partyExpPerHour: pace.expPerHour,
    limitedBy: limit.p.m.name,
    hpLost: own.hpLost,
    mpSpent: own.mpSpent,
    methods: per.map(
      (p) =>
        p.m.name +
        ': ' +
        (opens(p.m) ? 'backstab, then ' : '') +
        (p.method === 'seen' ? 'damage seen in play' : methodName(D, p.method || 'attack'))
    )
  };
  if (worth && !worth(done)) return done;
  // Each member's chance of dying: a monster picks one of the front rank a round.
  const ix = index(D);
  const partyOut = (mob: HuntMonster): { out: number; first: number } => {
    let out = 0;
    let first = 0;
    for (const p of per) {
      const best = bestOf(D, p.m, entryOf(D, p.m, mob));
      if (best && !best.immune && best.avg > 0) {
        out += best.avg;
        first += best.first;
      }
    }
    return { out, first };
  };
  let risk: HuntRisk | null = null;
  for (const p of per) {
    if (p.m.char.backRank) continue;
    const sh = p.m.sheet;
    const hp0 = Math.max(1, sh.restFrom * sh.hp);
    const fleeAt = (p.m.opts.flee || 0) * sh.hp;
    const one: HuntRisk = {
      ...riskOf(D, lair, rows, {
        hp0,
        heal: healFor(p),
        pTarget: 1 / F,
        fleeAt,
        numMobs: shape.numMobs,
        area: false,
        lairsPerHour: pace.lairsPerHour,
        perOf: (r) => entryOf(D, p.m, r.mob).dmg.per,
        solo: (n) => {
          const mob = ix.mob.get(n);
          if (!mob) return null;
          const po = partyOut(mob);
          const rk =
            po.out > 0
              ? calcCombatRounds(po.out, mob.hp, mob.hpr, po.first, 0, stock)
              : NO_KILL_ROUNDS;
          const alone = { per: entryOf(D, p.m, mob).dmg.per, rtk: rk, fol: followChance(mob) };
          return {
            name: mob.name,
            p: walkInDeaths('w' + n + p.m.name, alone, hp0, healFor(p), 1 / F, fleeAt)
          };
        }
      }),
      who: p.m.name
    };
    if (!risk) risk = one;
    else {
      // The party's deaths an hour are every member's; the figures shown are for whoever dies most.
      const worse: HuntRisk = one.deathsPerHour > risk.deathsPerHour ? one : risk;
      risk = {
        ...worse,
        deathsPerHour: risk.deathsPerHour + one.deathsPerHour,
        own: risk.own + one.own,
        wander: risk.wander + one.wander
      };
    }
  }
  return risk ? { ...done, ...refuseDeadly(done.expPerHour, risk, lead.opts.maxDeaths) } : done;
}

/** Every lair group of the data, or those `lairFilter` keeps, priced for a party, a lair group a step. */
export function* evaluatingParty(
  D: HuntData,
  members: HuntParty,
  lairFilter?: (lair: HuntLair) => boolean
): Generator<void, HuntEvaluation<HuntPartyResult>> {
  const out: HuntPartyResult[] = [];
  for (const lair of D.lairs) {
    if (lairFilter && !lairFilter(lair)) continue;
    const r = partyLairResult(D, members, lair);
    if (r) out.push(r);
    yield;
  }
  return { sheet: members[0].sheet, lairs: out, opts: members[0].opts };
}
