/**
 * The item in the pack that takes the most off the sneak roll, when it takes
 * enough to make sneaking a lost cause: a log raft is Stealth -125, a wooden
 * skiff -100. `SneakGiveUp` and `RaftNeeds` read it; `mudengine-automation` ›
 * `parts/walking.md` has the rule.
 */
import { STEALTH_ABILITY } from './abilities';
import { abilitySum } from './light';

/** An item row as far as its name and its abilities go. */
export interface StealthRow {
  name: string;
  abilities?: ReadonlyArray<readonly [number, number]>;
}

export interface StealthLoss {
  name: string;
  /** The row's Stealth, below zero. */
  stealth: number;
}

/** The row's own Stealth, below zero for one that hampers. */
function stealthOf(row: StealthRow): number {
  return abilitySum(row.abilities ?? [], STEALTH_ABILITY);
}

/** Whether the row takes `heavyAt` or more off Stealth. */
export function takesHeavyStealth(row: StealthRow, heavyAt: number): boolean {
  return stealthOf(row) <= -heavyAt;
}

/**
 * The pack's row with the lowest Stealth at `-heavyAt` or below, or null.
 * Null too for a pack nobody has listed (`packRows`), which rules out nothing.
 */
export function heaviestStealthLoss(
  rows: readonly number[] | null,
  item: (id: number) => StealthRow | undefined,
  heavyAt: number
): StealthLoss | null {
  let heaviest: StealthLoss | null = null;
  for (const id of rows ?? []) {
    const row = item(id);
    if (row === undefined || !takesHeavyStealth(row, heavyAt)) continue;
    const stealth = stealthOf(row);
    if (heaviest !== null && stealth >= heaviest.stealth) continue;
    heaviest = { name: row.name, stealth };
  }
  return heaviest;
}
