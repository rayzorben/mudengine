/**
 * Cast Until: a bless spell whose effect is rolled each cast (`mana flux` is
 * `ManaRegen` -89 to 179 at level 26) is cast again until the `abil` list's
 * Spell effects section shows the ability at the number the row asks for
 * (`BlessingConfig.until`). The row's shape, what a spell can roll, and how
 * the `abil` list is read against the row; `RollReading`
 * (`src/main/automation/`) acts on it. See `mudengine-automation` >
 * `parts/recovery.md`.
 *
 * Dependency-free like everything in `shared/`.
 */
import type { AbilitySums } from './character';
import { scaledPower, type SpellScaling } from './menace';
import { int, isRecord } from './values';
import type { WorldSpell } from './world';

/** The ability a row's spell is cast for, and the least its Spell effects sum may be. */
export interface CastUntil {
  /**
   * The realm's ability id, as `abil` prints it: `ManaRegen(145)`. 0 is a row
   * switched on with no ability typed yet: kept, so the form does not lose
   * it, and read as nothing to wait for (`readsAbility`).
   */
  ability: number;
  atLeast: number;
}

/** The server defines 422 ability types and Paradigm prints ids past 1100. */
const MOST_ABILITY_ID = 9999;
/** Wider than any sum the realm prints for one ability. */
const SUMS = [-99_999, 99_999] as const;

/** A row's `until` as the options file or a draft states it; undefined for none. */
export function asCastUntil(value: unknown): CastUntil | undefined {
  if (!isRecord(value)) return undefined;
  return {
    ability: int(value['ability'], 0, 0, MOST_ABILITY_ID),
    atLeast: int(value['atLeast'], 0, ...SUMS)
  };
}

/** Whether the row names an ability to read. Without one it is cast once, as a row with no `until`. */
export function readsAbility(until: CastUntil): boolean {
  return until.ability > 0;
}

/** What a settings picker needs to offer Cast Until on a spell: what it rolls, how, and its cost. */
export interface SpellRolls {
  /** The abilities the spell's power is rolled into: those its row states at 0. */
  abilities: number[];
  scaling: SpellScaling;
  mana: number | null;
}

/**
 * What a spell rolls, or undefined where it rolls nothing: an ability stated
 * at 0 takes the spell's power (`Spell.RollAndApplySpellAbilities`,
 * `abil.Sum == 0 ? modifiedValue : abil.Sum`), and a power of one figure
 * with no growth is not a roll.
 */
export function rollsOf(spell: WorldSpell): SpellRolls | undefined {
  const abilities = (spell.abilities ?? []).filter(([, value]) => value === 0).map(([id]) => id);
  if (abilities.length === 0 || spell.power === undefined) return undefined;
  const { power, cap, minGrowth, maxGrowth } = spell;
  if (power[0] === power[1] && minGrowth === undefined && maxGrowth === undefined) return undefined;
  return {
    abilities,
    scaling: {
      power,
      ...(cap !== undefined ? { cap } : {}),
      ...(minGrowth !== undefined ? { minGrowth } : {}),
      ...(maxGrowth !== undefined ? { maxGrowth } : {})
    },
    mana: spell.mana ?? null
  };
}

/** The least and most one cast rolls at a level, low end first. */
export function rollRange(scaling: SpellScaling, level: number): [number, number] {
  const [a, b] = scaledPower(scaling, level);
  return [Math.min(a, b), Math.max(a, b)];
}

/** The share of casts that roll `atLeast` or more, every figure in the range as likely as the next. */
export function reachOf([low, high]: readonly [number, number], atLeast: number): number {
  const reaching = Math.min(high - low + 1, Math.max(0, high - atLeast + 1));
  return reaching / (high - low + 1);
}

/**
 * The most one cast of a row's spell gives its ability at a level: the row's
 * stated figure, or the top of the power an ability stated at 0 takes. Null
 * where that is not known: no realm row, no level for a spell that scales,
 * or an ability the spell's row does not name.
 */
export function mostRolled(
  spell: WorldSpell | null,
  ability: number,
  level: number | null
): number | null {
  const stated = spell?.abilities?.find(([id]) => id === ability)?.[1];
  if (spell === null || stated === undefined) return null;
  if (stated !== 0) return stated;
  return level === null ? null : rollRange(spell, level)[1];
}

/**
 * The command that states one ability alone, four rows at most against the
 * whole list's sixty: `abil 145` answers `spells:  ManaRegen(145)  0071`
 * (Cretin on Paradigm, OCI 2026-12-12 03:22 UTC), or on another Paradigm
 * game the total alone, `JumpKDmg(94)  14` (Brackle, 2026-12-22).
 */
export function abilityAsk(id: number): string {
  return `abil ${id}`;
}

/** The id an `abil <id>` command asks about, typed or sent; null for any other command. */
export function abilityAsked(command: string): number | null {
  const id = /^abil\s+(\d+)$/i.exec(command.trim())?.[1];
  return id === undefined ? null : Number(id);
}

/** When an ability's Spell effects figure was last read: off the whole list, or its own `abil <id>` answer since. */
export function spellEffectAt(list: AbilitySums, id: number): number {
  return Math.max(list.at, list.rowsAt?.[id] ?? 0);
}

/**
 * What the `abil` list's Spell effects section sums an ability to: its
 * figure, zero where a complete list's section leaves it out, null where the
 * list was kept without the section or stopped short of saying.
 */
export function spellEffectSum(list: AbilitySums | null, id: number): number | null {
  const spells = list?.spells;
  if (list === null || spells === undefined) return null;
  return spells[id] ?? (list.complete ? 0 : null);
}
