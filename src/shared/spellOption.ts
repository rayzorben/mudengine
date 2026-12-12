/**
 * A spell as a settings picker offers it (`SpellOption`), built from its name
 * and the realm's row: one reading for the character's own book and for the
 * realm's castable list.
 *
 * Dependency-free like everything in `shared/`.
 */
import { rollsOf } from './castUntil';
import type { SpellOption } from './ipc';
import { servesOf, spellTargeting } from './spellcraft';
import type { WorldSpell } from './world';

/**
 * `row` is null where the realm cannot name the spell: it then reads as
 * `unknown` targeting with no `serves`, which every picker offers rather than
 * hides, so a derivative realm does not empty a field.
 */
export function spellOptionOf(
  spell: { name: string; short: string | null },
  row: WorldSpell | null,
  byId: (id: number) => WorldSpell | null | undefined
): SpellOption {
  const rolls = row === null ? undefined : rollsOf(row);
  return {
    name: spell.name,
    short: spell.short,
    targeting: spellTargeting(row?.targets),
    ...(row === null ? {} : { serves: servesOf(row, byId) }),
    ...(rolls !== undefined ? { rolls } : {})
  };
}
