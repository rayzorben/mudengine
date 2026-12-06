/**
 * The realm's spells by the words that name one exactly: the name, and the
 * abbreviation a cast sends. Built once per spell table for
 * `Catalogue.spellNamed`, which is asked many times on every character update.
 */
import type { WorldSpell } from '../../shared/world';

/** Each lower-cased name and abbreviation to the first row in table order that carries it. */
export interface SpellWords {
  readonly byName: ReadonlyMap<string, WorldSpell>;
  readonly byShort: ReadonlyMap<string, WorldSpell>;
}

/**
 * The first row wins a word two rows share, as a walk down the table would
 * find it; a name is asked before an abbreviation, whatever their order.
 */
export function spellWordsOf(spells: readonly WorldSpell[]): SpellWords {
  const byName = new Map<string, WorldSpell>();
  const byShort = new Map<string, WorldSpell>();
  for (const spell of spells) {
    const name = spell.name.toLowerCase();
    if (!byName.has(name)) byName.set(name, spell);
    const short = spell.short?.toLowerCase();
    if (short !== undefined && !byShort.has(short)) byShort.set(short, spell);
  }
  return { byName, byShort };
}
