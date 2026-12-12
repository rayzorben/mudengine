/**
 * What a loop's stash point hides (issue 11, 2026-12-12): MegaMUD's Stash
 * Point, which hides the items marked Auto-Stash above their minimum to carry,
 * and coin up to a chosen coin type.
 *
 * Two lists mark an item, and this is the one place both are read: the stash
 * list (`automation.stash`, kept count and where) and a supplies row with
 * `stash` (its extra above `max`). Where both name an item the stash list
 * wins, being the more particular. A stop's `stash: true` hides every row
 * marked `every`; a stop's list hides what it names, each down to the count
 * its row keeps (none for a name no row has). Worn copies are never counted:
 * `hide <name>` takes an unworn copy first and a worn one after, so counting
 * the worn one would hide it. Pure and dependency-free like all of `shared/`.
 */
import { DENOMINATIONS, type CharacterState, type Denomination } from './character';
import type { StashAt } from './loops';
import type { StashConfig, SupplyItem } from './packConfig';
import { bareName } from './items';
import { carriedCount } from './supplies';

/** One item to hide, and how many copies. */
export interface StashPick {
  name: string;
  count: number;
}

/** One coin to hide, and how many. */
export interface CoinPick {
  coin: Denomination;
  count: number;
}

export interface StashPlan {
  items: StashPick[];
  coins: CoinPick[];
}

/** What to hide at a stop that says `at`. */
export function stashPlan(
  state: CharacterState,
  at: StashAt,
  stash: StashConfig,
  supplies: readonly SupplyItem[]
): StashPlan {
  const keeps = new Map<string, number>();
  const named = at === true ? null : new Set(at.map(bareName));
  for (const row of supplies) {
    if (row.stash !== true) continue;
    const key = bareName(row.name);
    if (named === null || named.has(key)) keeps.set(key, row.max);
  }
  for (const row of stash.items) {
    const key = bareName(row.name);
    if (named === null ? row.where === 'every' : named.has(key)) keeps.set(key, row.keep);
  }
  // A name the stop gives that no row has is hidden whole.
  for (const key of named ?? []) if (!keeps.has(key)) keeps.set(key, 0);

  const items: StashPick[] = [];
  for (const [name, keep] of keeps) {
    const count = carriedCount(state, name, { unworn: true }) - keep;
    if (count > 0) items.push({ name, count });
  }
  return { items, coins: at === true ? coinPicks(state, stash.coinsUpTo) : [] };
}

/** Every coin from copper up to `upTo` the purse holds; none while the purse is unread. */
function coinPicks(state: CharacterState, upTo: Denomination | null): CoinPick[] {
  if (upTo === null) return [];
  // Richest first in the ladder, so copper is the last; hide from copper up.
  const ladder = [...DENOMINATIONS].reverse();
  const picks: CoinPick[] = [];
  for (const coin of ladder.slice(0, ladder.indexOf(upTo) + 1)) {
    const count = state.inventory.coins[coin];
    if (count !== null && count > 0) picks.push({ coin, count });
  }
  return picks;
}

/** Whether anything would be hidden. */
export const stashesAnything = (plan: StashPlan): boolean =>
  plan.items.length > 0 || plan.coins.length > 0;
