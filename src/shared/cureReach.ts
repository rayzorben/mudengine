/**
 * Whether a cure spell ends the effects up that cause a condition, read off
 * the realm's rows (`removesEffect`). GitHub #16: `cure blindness` is
 * `DispellMagic` 107 and ends a blind globe; globe of darkness carries no 107
 * and is left up, so casting it there spends mana for nothing. GitHub #28:
 * the same holds for the cure a party member casts on `@blind`.
 */
import { HAZARD_ABILITY, carriesAbility } from './abilities';
import { buffNames, type ActiveBuff } from './character';
import { removesEffect } from './blessingeffects';
import { blinds } from './spellcraft';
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
  return reachOf(
    cure === null ? null : (spell) => removesEffect(cure, spell),
    buffs,
    spellOf,
    causesIt
  );
}

/** The cause test for blindness, `blinds` at the darkest light any light lifts. */
export const blindCause =
  (darkest: number) =>
  (spell: WorldSpell): boolean =>
    blinds(spell, darkest);

/**
 * What to do with a cure, by its reach: `try` where it ends every cause or
 * nothing says; `cannot end` where it ends none; `not again` where it ends
 * only some of what a cause could be and was tried this onset, since still
 * blind after it is the answer. Read by the self cure (`Cures`) and the ask
 * for one (`BlindAsk`).
 */
export type CureVerdict = 'try' | 'cannot end' | 'not again';

export function cureVerdict(reach: CureReach, triedThisOnset: boolean): CureVerdict {
  if (reach === 'cannot end') return 'cannot end';
  if (reach === 'may end' && triedThisOnset) return 'not again';
  return 'try';
}

/**
 * What a party member's answer to `@blind` could end. Whoever answers casts a
 * blindness cure, and a spell is one by dispelling `BlindUser` (107,
 * `spellServes`), so it ends a cause only where the cause carries 107. On
 * GitHub #28 the captain of the guard's `darkness hits` (443) is `Illu` −999
 * with no 107 on GreaterMUD and MajorMUD 1.11p alike, and Cadderly's cure
 * blindness left it up until it wore off.
 */
export function blindAskReach(
  buffs: readonly ActiveBuff[],
  spellOf: (name: string) => WorldSpell | null,
  darkest: number
): CureReading {
  return reachOf(
    (spell) => carriesAbility(spell.abilities, HAZARD_ABILITY.blind),
    buffs,
    spellOf,
    blindCause(darkest)
  );
}

function reachOf(
  removes: ((spell: WorldSpell) => boolean) | null,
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
  if (removes === null || causing.length === 0) return { reach: 'unknown', causes };
  const removed = causing.map(({ could }) => ({
    all: could.length,
    ends: could.filter(removes).length
  }));
  if (removed.every(({ all, ends }) => ends === all)) return { reach: 'ends', causes };
  if (removed.some(({ ends }) => ends > 0)) return { reach: 'may end', causes };
  return { reach: 'cannot end', causes };
}
