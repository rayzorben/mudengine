/**
 * Damage a spell does to somebody in the room, read off the server's message
 * table where no frame reads it: `fat salamander takes 4 damage from the
 * cold!` is row 1069, printed by spell 400's cast (Paradigm's cold rooms, OCI
 * captures 2026-11; 8,000 lines unread).
 *
 * The line names the struck and the figure and never who dealt it, so it is a
 * `user-hits` with no attacker and `source: spell`: the monster's damage goes
 * on its ledger as nobody's blow, and `readsAsProc` never takes it for this
 * character's weapon. See `mudengine-wire` › `parts/combat.md`.
 */
import type { MessageHit } from '../../shared/messages';

/** The groups of the blow, or null where the row is not a spell's damage on somebody else. */
export function spellDamageOf(
  hit: MessageHit,
  spellName: (id: number) => string | undefined
): Record<string, string> | null {
  // Only a row of kind `other`: a cast's own row (`You cast healing rain on your party, healing
  // 22 damage!`) is the caster's confirmation, which `asRealmMessage` reads as `spell-cast`.
  if (hit.kind !== 'other' || hit.spells.length === 0 || hit.role === 2) return null;
  if (!/\bdamage\b/.test(hit.template)) return null;
  const names = hit.fills.filter((fill, i) => hit.numeric[i] !== true && fill.length > 0);
  const figures = hit.fills.filter((_, i) => hit.numeric[i] === true);
  const [target] = names;
  const [damage] = figures;
  if (names.length !== 1 || figures.length !== 1 || target === undefined || damage === undefined)
    return null;
  // `Fire burns adult red dragon for -3 damage!`: a figure below nought is no damage dealt.
  if (!/^\d+$/.test(damage)) return null;
  if (/^you$/i.test(target)) return null;
  // Named only where one spell prints the row: several would be a guess.
  const spell = hit.spells.length === 1 ? spellName(hit.spells[0]!) : undefined;
  return {
    target,
    damage,
    source: 'spell',
    message: String(hit.number),
    ...(spell === undefined ? {} : { spell })
  };
}
