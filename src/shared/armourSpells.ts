/**
 * The armour spells kept up whatever else is (`automation.spells.armourSpells`,
 * Ray, 2027-01-01): every spell in the book that adds armour class, damage
 * resistance, protection from evil or dodge to its caster and cancels nothing
 * kept up, one of each set that cancel each other. They are not weighed
 * against a fight; the mana floor is what holds them. See mudengine-automation ›
 * *Recovery*.
 *
 * Dependency-free, like everything in `shared/`.
 */
import { EFFECT_ABILITY, PROTECTION_ABILITY } from './abilities';
import type { Alignment } from './alignment';
import { effectOf, exclusive, takesOff, type BlessingEffect } from './blessingeffects';
import { selfRow, type BlessingConfig } from './blessings';
import { buffNames, type ActiveBuff } from './character';
import { alignmentRefuses } from './gear';
import { abilityValueAt, roundsOf, scaledDuration } from './menace';
import { sameSpell, spellTargeting, type CastableSpell } from './spellcraft';
import type { WorldSpell } from './world';

/** `AC Blur` (10), the armour class ethereal shield and way of iron skin add. */
const BLUR_ABILITY = 10;

/** The rows that make a spell an armour spell, each in the server's internal points. */
const ARMOUR_ABILITIES = [
  EFFECT_ABILITY.armourClass,
  EFFECT_ABILITY.damageResist,
  EFFECT_ABILITY.dodge,
  BLUR_ABILITY,
  PROTECTION_ABILITY.evil
] as const;

/**
 * The least rounds a spell must stay up, a minute of fighting. The level 50
 * shields (manashield, bladed sphere, protective shell) last three for 25
 * mana, which would hold the mana at its floor.
 */
const LEAST_ROUNDS = 12;

/** Why an armour spell in the book is not kept up. */
export type ArmourRefusal =
  /** It and `other`, which is kept up or up now, take each other off. */
  | { kind: 'cancels'; other: string }
  /** It lasts under the least rounds worth a cast. */
  | { kind: 'short' }
  /** Its alignment gate refuses this character. */
  | { kind: 'alignment' };

export interface ArmourSpells {
  /** The rows to cast, the most armour first. */
  rows: readonly BlessingConfig[];
  passed: ReadonlyArray<{ spell: string; why: ArmourRefusal }>;
}

export const NO_ARMOUR_SPELLS: ArmourSpells = { rows: [], passed: [] };

export interface ArmourSpellsInput {
  book: ReadonlyArray<CastableSpell & { level?: number | null }> | null | undefined;
  level: number | null;
  /** The character's own, off `who`; null unread, which refuses nothing. */
  alignment: Alignment | null;
  /** What is up now: a cast never takes one of these off. */
  buffs: ReadonlyArray<Pick<ActiveBuff, 'spell' | 'candidates'>>;
  /** The self rows cast anyway; an armour spell gives way to each. */
  kept: readonly BlessingConfig[];
  /** The player's self rows: a spell listed there is cast by its own row. */
  own: readonly BlessingConfig[];
  /** The mana floor of a spell with no row of its own. */
  minMana: number;
  spellOf(name: string): WorldSpell | null;
}

/** The armour spells to keep up beside `kept`, and the ones left out with why. */
export function armourSpells(input: ArmourSpellsInput): ArmourSpells {
  const { book, level, spellOf } = input;
  if (level === null) return NO_ARMOUR_SPELLS;
  const same = (a: string, b: string): boolean => sameSpell(a, b, book, spellOf);
  const keptRows = input.kept.filter((row) => row.target === 'self');

  const found = castableSpells(book, level, spellOf)
    .filter(({ name }) => !keptRows.some((row) => same(row.spell, name)))
    .flatMap(({ name, spell }) => {
      const armour = armourOf(spell, level);
      return armour === null ? [] : [{ name, spell, armour }];
    })
    .sort((a, b) => b.armour - a.armour || (a.spell.mana ?? 0) - (b.spell.mana ?? 0));

  const taken = keptRows.flatMap((row) => spellOf(row.spell) ?? []);
  // A buff whose sentence could mean the spell itself is that spell up, and no other to cancel.
  const upBeside = (name: string): WorldSpell[] =>
    input.buffs
      .filter((buff) => !buffNames(buff).some((each) => same(each, name)))
      .flatMap((buff) => spellOf(buff.spell) ?? []);

  const rows: BlessingConfig[] = [];
  const passed: Array<{ spell: string; why: ArmourRefusal }> = [];
  for (const { name, spell } of found) {
    const other =
      taken.find((each) => exclusive(each, spell)) ??
      upBeside(name).find((each) => takesOff(spell, each));
    const why: ArmourRefusal | null =
      input.alignment !== null && alignmentRefuses(spell.abilities ?? [], input.alignment)
        ? { kind: 'alignment' }
        : roundsOf(scaledDuration(spell, level)) < LEAST_ROUNDS
          ? { kind: 'short' }
          : other !== undefined
            ? { kind: 'cancels', other: other.name }
            : null;
    if (why !== null) {
      passed.push({ spell: name, why });
      continue;
    }
    taken.push(spell);
    rows.push(
      input.own.find((row) => row.target === 'self' && same(row.spell, name)) ??
        selfRow(name, input.minMana)
    );
  }
  return { rows, passed };
}

/**
 * The armour a spell puts on its caster, in internal points summed, or null
 * where it is no armour spell: cast on somebody else or the whole party, free
 * (a Mystic's forms, which change how it fights), or one that lowers a
 * fighting figure at the low end of its roll (way of the boar's armour class,
 * chaos shield's damage resistance). Barkskin's fire resistance is none:
 * players keep it up for the armour.
 */
function armourOf(spell: WorldSpell, level: number): number | null {
  const aim = spellTargeting(spell.targets);
  if (aim !== 'self' && aim !== 'friendly') return null;
  if (spell.mana === undefined || spell.mana <= 0) return null;
  const points = ARMOUR_ABILITIES.map((ability) => abilityValueAt(spell, ability, level) ?? 0);
  if (points.some((value) => value < 0)) return null;
  const effect = effectOf(spell, level);
  if (effect !== null && takesAnyOff(effect)) return null;
  const total = points.reduce((sum, value) => sum + value, 0);
  return total > 0 ? total : null;
}

function takesAnyOff(effect: BlessingEffect): boolean {
  const { martialAccuracy, martialDamage, ...flat } = effect;
  return [flat, martialAccuracy, martialDamage].some((rows) =>
    Object.values(rows).some((value) => value < 0)
  );
}

/** The book's spells the realm holds and the character is of a level to cast, by the book's spelling. */
export function castableSpells(
  book: ReadonlyArray<CastableSpell & { level?: number | null }> | null | undefined,
  level: number,
  spellOf: (name: string) => WorldSpell | null
): Array<{ name: string; spell: WorldSpell }> {
  return (book ?? []).flatMap((known) => {
    const spell = spellOf(known.name);
    return spell === null || (known.level ?? spell.level ?? 0) > level
      ? []
      : [{ name: known.name, spell }];
  });
}
