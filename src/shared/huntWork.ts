/**
 * Each of the hunting planner's asks (`huntPlan.ts`) answered from a realm's
 * `HuntData`, as steps: a lair group priced or a gear set scored a step, so a
 * worker runs one to its end and main, where no worker runs, runs it a slice
 * at a time. Null answers an ask that names a lair or loop the data does not
 * hold. The search of a pool is `HuntPlans`', a lair a job, so the lairs are
 * searched side by side.
 */
import { evaluating, lairResult } from './huntLair';
import {
  candidates,
  lairScore,
  scoringSwaps,
  searchingLair,
  type HuntCandidates,
  type HuntSwaps
} from './huntGear';
import type { HuntData, HuntLair } from './huntData';
import { loopResult, type HuntPricedLair } from './huntLoop';
import { evaluatingParty, memberOf, partyLairResult, type HuntParty } from './huntParty';
import {
  wireOf,
  type HuntEvaluateReply,
  type HuntFound,
  type HuntMembers,
  type HuntScope,
  type HuntScoreAsk,
  type HuntScored,
  type HuntSearchAsk,
  type HuntSwapsAsk
} from './huntPlan';
import type { HuntSheet } from './huntSheet';

/** Lair groups priced for the members, the first in its own gear, with the sheet the loops are walked by. */
function* pricing(
  D: HuntData,
  members: HuntMembers,
  rounds: number,
  lairFilter?: (lair: HuntLair) => boolean
): Generator<void, { sheet: HuntSheet; lairs: readonly HuntPricedLair[] }> {
  const [lead, ...mates] = members;
  if (mates.length === 0) {
    return yield* evaluating(D, lead.char, lead.gear, { rounds }, lairFilter);
  }
  const party: HuntParty = [
    memberOf(D, lead, rounds),
    ...mates.map((mate) => memberOf(D, mate, rounds))
  ];
  return yield* evaluatingParty(D, party, lairFilter);
}

const lairNamed = (D: HuntData, g: string): HuntLair | undefined =>
  D.lairs.find((lair) => lair.g === g);

const candidatesFor = (D: HuntData, members: HuntMembers, scope: HuntScope): HuntCandidates =>
  candidates(D, members[0].char, new Set(scope.excluded), { noLimited: scope.noLimited });

/** Every lair group and every loop of the data, priced for the members. */
export function* evaluated(
  D: HuntData,
  ask: { readonly members: HuntMembers; readonly rounds: number }
): Generator<void, HuntEvaluateReply> {
  const { sheet, lairs } = yield* pricing(D, ask.members, ask.rounds);
  const by = new Map(lairs.map((lair) => [lair.lair.g, lair]));
  const lairOf = new Map(D.lairs.map((lair) => [lair.g, lair]));
  const loops = D.loops.map((loop) => loopResult(D, sheet, loop, by, (g) => lairOf.get(g)));
  return wireOf(lairs, loops);
}

/** For each slot, the three items that change the first member's exp at a lair most. */
export function* swapped(D: HuntData, ask: HuntSwapsAsk): Generator<void, HuntSwaps | null> {
  const lair = lairNamed(D, ask.lair);
  if (lair === undefined) return null;
  const score = lairScore(D, ask.members, lair, ask.rounds);
  return yield* scoringSwaps(D, ask.members[0].gear, candidatesFor(D, ask.members, ask), score);
}

/** The best gear found for the first member at a lair. */
export function* searched(D: HuntData, ask: HuntSearchAsk): Generator<void, HuntFound | null> {
  const lair = lairNamed(D, ask.lair);
  if (lair === undefined) return null;
  const bySlot = candidatesFor(D, ask.members, ask);
  const found = yield* searchingLair(D, ask.members, bySlot, lair, ask.quick);
  return { lair: lair.g, ...found };
}

/** Each gear set priced at a lair or on a whole loop, the first member wearing it and the others their own. */
export function* scored(D: HuntData, ask: HuntScoreAsk): Generator<void, HuntScored[] | null> {
  const [lead, ...mates] = ask.members;
  const worn = ask.gears.map((gear): HuntMembers => [{ ...lead, gear }, ...mates]);
  const exp = (value: number): number => (Number.isFinite(value) ? value : 0);
  const out: HuntScored[] = [];
  if ('lair' in ask.spot) {
    const lair = lairNamed(D, ask.spot.lair);
    if (lair === undefined) return null;
    for (const members of worn) {
      const [self, ...others] = members.map((member) => memberOf(D, member, ask.rounds));
      if (self === undefined) return null;
      const r =
        others.length > 0
          ? partyLairResult(D, [self, ...others], lair)
          : lairResult(D, self.sheet, lair, self.opts);
      out.push(
        r === null
          ? { exp: 0, reason: 'no exp', at: null }
          : { exp: exp(r.expPerHour), reason: r.reason, at: null }
      );
      yield;
    }
    return out;
  }
  const { loop: name } = ask.spot;
  const loop = D.loops.find((one) => one.name === name);
  if (loop === undefined) return null;
  const lairOf = new Map(D.lairs.map((lair) => [lair.g, lair]));
  for (const members of worn) {
    const { sheet, lairs } = yield* pricing(
      D,
      members,
      ask.rounds,
      (lair) => lair.g in loop.groups
    );
    const by = new Map(lairs.map((lair) => [lair.lair.g, lair]));
    const r = loopResult(D, sheet, loop, by, (g) => lairOf.get(g));
    out.push(
      r.blocked !== null
        ? { exp: 0, reason: r.blocked.reason, at: r.blocked.lair.g }
        : { exp: exp(r.expPerHour), reason: '', at: null }
    );
  }
  return out;
}

/** A quick search's score has to pass this for its lair to be worth a full search. */
const WORTH_A_FULL_SEARCH = 1;
/** How many of a pool's lairs are searched in full. */
const FULL_SEARCHES = 4;

/**
 * The lairs of a pool to search in full, from each one's quick search in the
 * pool's order: the best four that pay, each to start from the gear its quick
 * search found. Equal scores keep the pool's order.
 */
export function worthFullSearch(quick: readonly (HuntFound | null)[]): HuntFound[] {
  return quick
    .flatMap((found) => (found !== null && found.score > WORTH_A_FULL_SEARCH ? [found] : []))
    .sort((a, b) => b.score - a.score)
    .slice(0, FULL_SEARCHES);
}

/** The full searches, best first. */
export function bestFirst(finals: readonly (HuntFound | null)[]): HuntFound[] {
  return finals.flatMap((found) => found ?? []).sort((a, b) => b.score - a.score);
}
