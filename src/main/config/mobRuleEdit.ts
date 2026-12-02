/**
 * One monster's row in one monster list, written into the file that holds the
 * list: the Combat card's Treat as and the monster card's Settings face. The
 * rest of the list is kept as it parses, a row that is replaced keeps its
 * place, and an emptied list loses its key, as a save of the form writes it.
 */
import { isNode, type Document } from 'yaml';

import { setKeeping } from './YamlFile';
import { MOB_RULES_MOST, normalizeMobRules, type MobRule } from '../../shared/mobRules';

/** Whose list a row is written into: a character's own, its realm's, or the options file's. */
export type MobRuleHome =
  { scope: 'character'; id: string } | { scope: 'realm'; realm: string } | { scope: 'global' };

/** Where each scope's list sits in its file: a realm's at the root, the other two under combat. */
export const REALM_MOB_RULES = ['mobRules'] as const;
export const COMBAT_MOB_RULES = ['automation', 'combat', 'mobRules'] as const;

/** The rows a list in a file states, as the client reads them. */
export function mobRulesAt(document: Document, at: readonly string[]): MobRule[] {
  const node = document.getIn(at, true);
  return normalizeMobRules(isNode(node) ? node.toJSON() : []);
}

/**
 * Puts `next(held)` where the monster's row is, or at the end where it has
 * none; null takes the row out. False where the list is full and the monster
 * has no row to replace, and nothing is written.
 */
export function writeMobRule(
  document: Document,
  at: readonly string[],
  mob: string,
  next: (held: MobRule | undefined) => MobRule | null
): boolean {
  const rows = mobRulesAt(document, at);
  const index = rows.findIndex((row) => row.mob === mob);
  const row = next(index < 0 ? undefined : rows[index]);
  if (row !== null && index < 0 && rows.length >= MOB_RULES_MOST) return false;
  const written =
    row === null
      ? rows.filter((_, each) => each !== index)
      : index < 0
        ? [...rows, row]
        : rows.map((held, each) => (each === index ? row : held));
  if (written.length > 0)
    setKeeping(
      document,
      at,
      written.map((each) => ({ ...each }))
    );
  else if (document.hasIn(at)) document.deleteIn(at);
  return true;
}
