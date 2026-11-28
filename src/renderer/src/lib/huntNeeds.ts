/**
 * The fewest gear changes that get a spot its best exp an hour found: the
 * best gear is searched for at the spot's lairs, then every changed slot the
 * figure does not need is put back to what is worn. The searching and the
 * pricing are main's (`huntSearch`, `huntScore`), asked through `NeedsAsks`,
 * so this file is the arithmetic between the answers.
 */
import { HUNT_SLOT_IDS, PAIRS, type HuntGear, type HuntSlotId } from '@shared/huntCharacter';
import type { HuntLoop } from '@shared/huntData';
import { HUNT_PLAN_LIMITS, type HuntScored, type HuntSpot } from '@shared/huntPlan';
import { tuning } from './tuning';

/** Slots changed together: a weapon with its off-hand, a pair of rings or wrists. */
export type NeedUnit = readonly HuntSlotId[];

export interface HuntNeeds {
  /** What the worn gear gets at the spot. */
  readonly base: HuntScored;
  /** Exp an hour with the changes, and the gear that gets it. */
  readonly exp: number;
  readonly gear: HuntGear;
  /** The changes, the one worth most first, each with the exp an hour it is worth. */
  readonly changes: readonly { readonly slots: NeedUnit; readonly worth: number }[];
}

/** What `findNeeds` asks main. Each answers null where the ask was dropped or refused. */
export interface NeedsAsks {
  /** The best gear found for a lair, starting from `gear`. */
  search(lair: string, gear: HuntGear, quick: boolean): Promise<HuntGear | null>;
  /** What each gear set gets at the spot. */
  score(spot: HuntSpot, gears: readonly HuntGear[]): Promise<readonly HuntScored[] | null>;
  /** True once the answer is no longer wanted: the rated character or its gear changed. */
  stale(): boolean;
}

/** The ask was dropped, or what it was for has changed. */
export class NeedsDropped extends Error {
  constructor() {
    super('the gear search was dropped');
    this.name = 'NeedsDropped';
  }
}

const worn = (gear: HuntGear, slot: HuntSlotId): number => gear[slot] ?? 0;

/** The slots where two gear sets differ, as the units that change together. */
export function unitsChanged(from: HuntGear, to: HuntGear): NeedUnit[] {
  const differs = HUNT_SLOT_IDS.filter((slot) => worn(from, slot) !== worn(to, slot));
  const units: NeedUnit[] = [];
  const used = new Set<HuntSlotId>();
  for (const slot of differs) {
    if (used.has(slot)) continue;
    const mate: HuntSlotId | undefined =
      slot === 'weapon' ? 'offhand' : slot === 'offhand' ? 'weapon' : PAIRS[slot];
    if (mate !== undefined && differs.includes(mate)) {
      units.push([slot, mate]);
      used.add(mate);
    } else units.push([slot]);
    used.add(slot);
  }
  return units;
}

/** `gear` with these units back to what `from` wears. */
export function reverted(gear: HuntGear, from: HuntGear, units: readonly NeedUnit[]): HuntGear {
  const next: Partial<Record<HuntSlotId, number>> = { ...gear };
  for (const unit of units) for (const slot of unit) next[slot] = worn(from, slot);
  return next;
}

/** The lairs whose best gear is tried on a loop: its two with most rooms, and the one that stops it. */
export function seedLairs(loop: HuntLoop, blockedAt: string | null): string[] {
  const groups = Object.keys(loop.groups)
    .sort((a, b) => (loop.groups[b] ?? 0) - (loop.groups[a] ?? 0))
    .slice(0, tuning().huntLoopSeeds);
  if (blockedAt !== null && !groups.includes(blockedAt)) groups.push(blockedAt);
  return groups;
}

/** How many slots the changes touch. */
export const changeCount = (needs: HuntNeeds): number =>
  needs.changes.reduce((sum, change) => sum + change.slots.length, 0);

/** Every gear set priced at the spot, in asks no larger than main takes. */
async function scoreAll(
  asks: NeedsAsks,
  spot: HuntSpot,
  gears: readonly HuntGear[]
): Promise<HuntScored[]> {
  const out: HuntScored[] = [];
  for (let at = 0; at < gears.length; at += HUNT_PLAN_LIMITS.gears) {
    if (asks.stale()) throw new NeedsDropped();
    const part = await asks.score(spot, gears.slice(at, at + HUNT_PLAN_LIMITS.gears));
    if (part === null) throw new NeedsDropped();
    out.push(...part);
  }
  return out;
}

/**
 * What a spot needs past what is worn. `seeds` are the lairs searched: the
 * lair itself, or a loop's `seedLairs`. A quick search starts from the worn
 * gear alone. Throws `NeedsDropped` where an answer is no longer wanted.
 */
export async function findNeeds(
  asks: NeedsAsks,
  spot: HuntSpot,
  seeds: readonly string[],
  wornGear: HuntGear,
  quick: boolean
): Promise<HuntNeeds> {
  // A change worth under `worthKeeping` of the best figure is not one the spot needs; putting slots back
  // stops `mostGivenUp` under it.
  const {
    huntGearWorthShare: worthKeeping,
    huntGearGivenUpShare: mostGivenUp,
    huntGearPasses: passes
  } = tuning();
  const gears: HuntGear[] = [wornGear];
  // One at a time: main runs the newest search only, and answers the one before it null.
  for (const lair of seeds) {
    if (asks.stale()) throw new NeedsDropped();
    const found = await asks.search(lair, wornGear, quick);
    if (found !== null) gears.push(found);
  }
  const scores = await scoreAll(asks, spot, gears);
  const [base] = scores;
  if (base === undefined) throw new NeedsDropped();
  const none: HuntNeeds = { base, exp: base.exp, gear: wornGear, changes: [] };
  let bestAt = 0;
  scores.forEach((score, at) => {
    if (score.exp > (scores[bestAt]?.exp ?? 0)) bestAt = at;
  });
  const top = scores[bestAt]?.exp ?? 0;
  const best = gears[bestAt];
  if (bestAt === 0 || best === undefined || top - base.exp <= top * worthKeeping) return none;

  const units = unitsChanged(wornGear, best);
  const single = await scoreAll(
    asks,
    spot,
    units.map((unit) => reverted(best, wornGear, [unit]))
  );
  const order = units
    .map((unit, at) => ({ unit, loss: top - (single[at]?.exp ?? 0) }))
    .sort((a, b) => a.loss - b.loss);
  const prefixes = order.map((_, at) =>
    reverted(
      best,
      wornGear,
      order.slice(0, at + 1).map((one) => one.unit)
    )
  );
  const prefixed = await scoreAll(asks, spot, prefixes);
  let back = 0;
  for (let k = 0; k < order.length; k += 1) {
    const loss = order[k]?.loss ?? 0;
    if (loss > top * worthKeeping || top - (prefixed[k]?.exp ?? 0) > top * mostGivenUp) break;
    back = k + 1;
  }
  const kept = order.slice(back);
  let gear = back > 0 ? (prefixes[back - 1] ?? best) : best;
  let exp = back > 0 ? (prefixed[back - 1]?.exp ?? top) : top;
  let worth = kept.map((one) => one.loss);
  // With the others back off, a change can be worth less than it was among them: the least of them goes too.
  for (let pass = 0; back > 0 && kept.length > 0 && pass < passes; pass += 1) {
    const now = gear;
    const alone = await scoreAll(
      asks,
      spot,
      kept.map((one) => reverted(now, wornGear, [one.unit]))
    );
    worth = alone.map((score) => exp - score.exp);
    const least = worth.indexOf(Math.min(...worth));
    const gone = kept[least];
    if (gone === undefined || (worth[least] ?? 0) > top * worthKeeping) break;
    gear = reverted(gear, wornGear, [gone.unit]);
    exp = alone[least]?.exp ?? exp;
    kept.splice(least, 1);
    worth.splice(least, 1);
  }
  if (kept.length === 0 || exp - base.exp <= top * worthKeeping) return none;
  return {
    base,
    exp,
    gear,
    changes: kept
      .map((one, at) => ({ slots: one.unit, worth: worth[at] ?? 0 }))
      .sort((a, b) => b.worth - a.worth)
  };
}
