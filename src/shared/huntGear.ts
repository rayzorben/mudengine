/**
 * The gear search: what a character may put in each slot (MMUD Explorer's
 * ItemIsUsableByChar, frmMain.frm), and the planner's search over the slots
 * for whatever a score makes largest: one changed slot at a lair, and the best
 * gear found for a lair. Each search is steps, a gear set scored a step, so
 * whoever runs it can hand the thread back between two.
 */
import { damageOutput } from './huntAttack';
import {
  PAIRS,
  SLOTS,
  slotAccepts,
  twoHanded,
  wearing,
  type HuntCharacter,
  type HuntGear,
  type HuntSlotId
} from './huntCharacter';
import {
  hasAbility,
  index,
  isStock,
  type HuntData,
  type HuntItem,
  type HuntLair
} from './huntData';
import { mobDamage, type HuntFoeSims } from './huntFoe';
import { lairResult, optsFor, type HuntUnrisked } from './huntLair';
import { memberOf, partyLairResult, type HuntMemberSpec } from './huntParty';
import { buildSheet } from './huntSheet';

/** Whether a character's class, race, level and alignment let it use an item. */
export function usable(
  D: HuntData,
  item: HuntItem,
  char: Pick<HuntCharacter, 'cls' | 'race' | 'level' | 'align'>
): boolean {
  const stock = isStock(D);
  const cls = char.cls === null ? undefined : index(D).cls.get(char.cls);
  let classOk = false;
  let magical = false;
  for (const [a, v] of item.ab) {
    if (a === 135 && v > char.level) return false;
    if (a === 136 && v < char.level) return false;
    if (a === 59 && v > 0 && v === char.cls) classOk = true;
    if (a === 28) magical = true;
    if (a === 97 || a === 98 || a === 112) {
      if (char.align === 'good' && a !== 97) return false;
      if (char.align === 'neutral' && a !== 112) return false;
      if (char.align === 'evil' && a !== 98) return false;
    }
    if (a === 110 && char.align === 'good') return false;
    if (a === 113 && char.align === 'neutral') return false;
    if (a === 111 && char.align === 'evil') return false;
  }
  if (item.rr.length && (char.race === null || !item.rr.includes(char.race))) return false;
  if (!cls) return true;
  if (magical && hasAbility(cls.ab, 51)) return false;
  if (!classOk) {
    if (item.cr.length) {
      if (!item.cr.includes(cls.n)) return false;
      classOk = true;
    }
  }
  if (classOk) return true;
  if (item.t === 0) {
    if (cls.at < item.at) return false;
    // Stock: a class held to one-handed weapons or staves takes an off-hand piece only when the piece names it.
    return !(
      stock &&
      item.w === 12 &&
      (cls.wt === 0 || cls.wt === 2 || cls.wt === 4 || cls.wt === 9)
    );
  }
  const w = item.wt;
  switch (cls.wt) {
    case 0:
      return w === 0;
    case 1:
      return w === 1;
    case 2:
      return w === 2;
    case 3:
      return w === 3;
    case 4:
      return w === 0 || w === 2;
    case 5:
      return w === 1 || w === 3;
    case 6:
      return w >= 2;
    case 7:
      return w <= 1;
    case 8:
      return true;
    case 9:
      return stock && (item.n === 68 || item.n === 100); // hardcoding from dll - dagger and quarterstaff
    default:
      return false;
  }
}

/** Slot to the items that may go in it. */
export type HuntCandidates = Readonly<Record<HuntSlotId, readonly HuntItem[]>>;

/** Items a character may put in each slot, after the exclusions. `noLimited` leaves out items the realm limits. */
export function candidates(
  D: HuntData,
  char: Pick<HuntCharacter, 'cls' | 'race' | 'level' | 'align'>,
  excluded?: ReadonlySet<number>,
  opts?: { readonly noLimited?: boolean }
): HuntCandidates {
  const bySlot: Record<HuntSlotId, HuntItem[]> = {
    head: [],
    ears: [],
    eyes: [],
    face: [],
    neck: [],
    back: [],
    torso: [],
    arms: [],
    wrist1: [],
    wrist2: [],
    hands: [],
    finger1: [],
    finger2: [],
    waist: [],
    legs: [],
    feet: [],
    worn: [],
    offhand: [],
    weapon: []
  };
  for (const item of D.items) {
    if (excluded && excluded.has(item.n)) continue;
    if (opts && opts.noLimited && item.lim > 0) continue;
    if (!usable(D, item, char)) continue;
    for (const slot of SLOTS) if (slotAccepts(slot, item)) bySlot[slot.id].push(item);
  }
  return bySlot;
}

/**
 * What a gear set is worth; larger is better. Given `over`, a set worth no more than it may be answered with
 * any figure that is no more than it either, which spares the score its slow part.
 */
export type HuntScore = (gear: HuntGear, over?: number) => number;

/** The slot's item worn in the other wrist or finger, which the same piece cannot also fill. */
const pairedWith = (gear: HuntGear, id: HuntSlotId): number | undefined => {
  const pair = PAIRS[id];
  return pair ? gear[pair] : undefined;
};

const heldTwoHanded = (D: HuntData, gear: HuntGear): boolean =>
  gear.weapon !== undefined && twoHanded(index(D).item.get(gear.weapon));

export interface HuntOptimised {
  readonly gear: HuntGear;
  readonly score: number;
  /** Gear sets scored on the way. */
  readonly evals: number;
}

/**
 * Coordinate ascent: one slot at a time, try every item it accepts and keep the best, until a whole pass
 * changes nothing. An item has to beat the best by a twentieth of a percent, so noise does not move gear.
 */
export function* optimising(
  D: HuntData,
  start: HuntGear,
  bySlot: HuntCandidates,
  score: HuntScore,
  locked?: ReadonlySet<HuntSlotId>,
  maxPasses = 4
): Generator<void, HuntOptimised> {
  const ix = index(D);
  let gear: HuntGear = { ...start };
  let best = score(gear);
  let evals = 1;
  yield;
  for (let pass = 0; pass < (maxPasses || 4); pass++) {
    let changed = false;
    for (const slot of SLOTS) {
      if (locked && locked.has(slot.id)) continue;
      if (slot.id === 'offhand' && heldTwoHanded(D, gear)) continue;
      const worn = gear[slot.id] || 0;
      let pick = worn;
      for (const n of [0, ...bySlot[slot.id].map((i) => i.n)]) {
        if (n === worn) continue;
        if (n && pairedWith(gear, slot.id) === n) continue;
        const over = best * 1.0005;
        const sc = score(wearing(gear, slot.id, n, ix.item.get(n)), over);
        evals++;
        if (sc > over) {
          best = sc;
          pick = n;
        }
        yield;
      }
      if (pick !== worn) {
        gear = wearing(gear, slot.id, pick, ix.item.get(pick));
        changed = true;
      }
    }
    if (!changed) break;
  }
  return { gear, score: best, evals };
}

export interface HuntSwaps {
  /** What the gear scores as it is. */
  readonly baseScore: number;
  /** For each slot, the three items that change the score most, as [item number, change]. */
  readonly slots: readonly {
    readonly slot: HuntSlotId;
    readonly tries: readonly (readonly [item: number, change: number])[];
  }[];
}

/** What changing one slot of a gear set does to its score, slot by slot. */
export function* scoringSwaps(
  D: HuntData,
  gear: HuntGear,
  bySlot: HuntCandidates,
  score: HuntScore
): Generator<void, HuntSwaps> {
  const baseScore = score(gear);
  const slots: { slot: HuntSlotId; tries: (readonly [number, number])[] }[] = [];
  for (const slot of SLOTS) {
    if (slot.id === 'offhand' && heldTwoHanded(D, gear)) continue;
    const worn = gear[slot.id] || 0;
    const tries: (readonly [number, number])[] = [];
    for (const it of bySlot[slot.id]) {
      if (it.n === worn || pairedWith(gear, slot.id) === it.n) continue;
      tries.push([it.n, score(wearing(gear, slot.id, it.n, it)) - baseScore]);
      yield;
    }
    tries.sort((a, b) => b[1] - a[1]);
    slots.push({ slot: slot.id, tries: tries.slice(0, 3) });
  }
  return { baseScore, slots };
}

/**
 * What a gear set is worth to the first of `members` at one lair: its exp an hour there, with two small terms
 * that only break ties, toward more damage out and less in. The others fight beside it in their own gear.
 */
export function lairScore(
  D: HuntData,
  members: readonly [HuntMemberSpec, ...HuntMemberSpec[]],
  lair: HuntLair,
  rounds: number,
  sims: HuntFoeSims = new Map()
): HuntScore {
  const [lead, ...others] = members;
  const mates = others.map((mate) => memberOf(D, mate, rounds, sims));
  const worthOf = (r: HuntUnrisked): number => r.expPerHour + r.dmgOut * 0.01 - r.avgDmg * 0.01;
  return (gear, over) => {
    const self = memberOf(D, { ...lead, gear }, rounds, sims);
    const worth = over === undefined ? undefined : (most: HuntUnrisked) => worthOf(most) > over;
    const r =
      mates.length > 0
        ? partyLairResult(D, [self, ...mates], lair, worth)
        : lairResult(D, self.sheet, lair, self.opts, self.cache, worth);
    return r ? worthOf(r) : 0;
  };
}

/** Rounds a monster is simulated for while a search scores gear: a quick look, and a full one. */
const QUICK_ROUNDS = 300;
const FULL_ROUNDS = 900;
/** Passes over the slots: a quick search, a full one, and each of a full search's two extra starts. */
const QUICK_PASSES = 3;
const FULL_PASSES = 5;
const SEED_PASSES = 2;

/**
 * The best gear found for the first of `members` at one lair, from the gear it wears. A full search also
 * starts from three more gear sets, since the ascent stops at the first set no one slot improves: the most
 * damage out, the least damage in, and nothing worn.
 */
export function* searchingLair(
  D: HuntData,
  members: readonly [HuntMemberSpec, ...HuntMemberSpec[]],
  bySlot: HuntCandidates,
  lair: HuntLair,
  quick: boolean
): Generator<void, HuntOptimised> {
  const { char, gear: start } = members[0];
  const seeds: HuntGear[] = [];
  const sims: HuntFoeSims = new Map();
  if (!quick) {
    const ix = index(D);
    const mobs = lair.mobs.flatMap((n) => ix.mob.get(n) ?? []);
    const hurt: HuntScore = (gear) => {
      const sheet = buildSheet(D, char, gear);
      const { methods } = optsFor(D, char, sheet);
      return mobs.reduce(
        (sum, mob) => sum + Math.max(...methods.map((m) => damageOutput(D, sheet, mob, m).avg)),
        0
      );
    };
    const safe: HuntScore = (gear) => {
      const sheet = buildSheet(D, char, gear);
      const taken = mobs.reduce(
        (sum, mob) => sum + mobDamage(D, sheet, mob, QUICK_ROUNDS, sims).avg,
        0
      );
      return -taken + hurt(gear) * 0.001;
    };
    seeds.push((yield* optimising(D, start, bySlot, hurt, undefined, SEED_PASSES)).gear);
    seeds.push((yield* optimising(D, start, bySlot, safe, undefined, SEED_PASSES)).gear);
    seeds.push({});
  }
  const score = lairScore(D, members, lair, quick ? QUICK_ROUNDS : FULL_ROUNDS, sims);
  const passes = quick ? QUICK_PASSES : FULL_PASSES;
  let best = yield* optimising(D, start, bySlot, score, undefined, passes);
  for (const seed of seeds) {
    const found = yield* optimising(D, seed, bySlot, score, undefined, passes);
    if (found.score > best.score) best = found;
  }
  return best;
}
