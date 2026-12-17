/**
 * Whether a cure spell ends the effects up that cause a condition, read off
 * the realm's rows (`removesEffect`). GitHub #16: `cure blindness` is
 * `DispellMagic` 107 and ends a blind globe; globe of darkness carries no 107
 * and is left up, so casting it there spends mana for nothing.
 */
import { buffNames, type ActiveBuff } from './character';
import { removesEffect } from './blessingeffects';
import type { WorldSpell } from './world';

/**
 * - `ends`: the cure removes every spell each cause could be.
 * - `may end`: it removes some of what a cause could be (one sentence, several
 *   spells: `You are enveloped in darkness!` is three).
 * - `cannot end`: it removes none of them.
 * - `unknown`: no effect up is known to cause the condition, or the realm
 *   does not name the cure, so nothing says it would fail.
 */
export type CureReach = 'ends' | 'may end' | 'cannot end' | 'unknown';

export interface CureReading {
  reach: CureReach;
  /** The effects up that cause the condition, by the name each buff is kept under. */
  causes: string[];
}

export function cureReach(
  cure: WorldSpell | null,
  buffs: readonly ActiveBuff[],
  spellOf: (name: string) => WorldSpell | null,
  causesIt: (spell: WorldSpell) => boolean
): CureReading {
  const causing = buffs
    .map((buff) => ({
      name: buff.spell,
      could: buffNames(buff)
        .flatMap((name) => spellOf(name) ?? [])
        .filter(causesIt)
    }))
    .filter((cause) => cause.could.length > 0);
  const causes = causing.map((cause) => cause.name);
  if (cure === null || causing.length === 0) return { reach: 'unknown', causes };
  const removed = causing.map(({ could }) => ({
    all: could.length,
    ends: could.filter((spell) => removesEffect(cure, spell)).length
  }));
  if (removed.every(({ all, ends }) => ends === all)) return { reach: 'ends', causes };
  if (removed.some(({ ends }) => ends > 0)) return { reach: 'may end', causes };
  return { reach: 'cannot end', causes };
}
