/**
 * The health and mana a character counts as full at, whatever set it has on.
 * A `wear` that raises a maximum leaves mana where it was: Cretin's 435/435
 * read 435/460 in the mana set and 435/435 out of it, and the idle rest sent
 * over 1,800 `wear`s in 45 s (OCI log of 2026-12-24 UTC). The points a change
 * of gear added are taken off the maximum until regeneration fills them or
 * the gear comes off. A rise with the gear of the last change still on, a
 * level or a spell, counts in full; one after a swap that moved no maximum
 * reads as the gear's. See `mudengine-automation` › parts/recovery.md,
 * *Standing still, the bigger gap is rested for*.
 */
import { wornNames, type CharacterState } from '../../shared/character';

/** A figure, its maximum, and how much of what is missing the gear put there. */
interface Figure {
  readonly value: number;
  readonly max: number;
  readonly added: number;
}

export interface FullAt {
  readonly hpMax: number | null;
  readonly manaMax: number | null;
}

export class WornMaximums {
  private hp: Figure | null = null;
  private mana: Figure | null = null;
  /**
   * What was worn when each maximum last changed, or at the first `i` listing,
   * which comes after the first statline. A `wear` line comes ahead of its own.
   */
  private hpWorn: string | null = null;
  private manaWorn: string | null = null;

  /** Safe to ask twice of one state: nothing has moved the second time. */
  read(state: CharacterState): FullAt {
    const { hp, hpMax, mana, manaMax } = state.vitals;
    const worn = wornNames(state.inventory)?.join('\n') ?? null;
    const hpWas = this.hp;
    this.hp = follow(hpWas, hp, hpMax, changed(this.hpWorn, worn));
    if (this.hpWorn === null || this.hp?.max !== hpWas?.max) this.hpWorn = worn;
    const manaWas = this.mana;
    this.mana = follow(manaWas, mana, manaMax, changed(this.manaWorn, worn));
    if (this.manaWorn === null || this.mana?.max !== manaWas?.max) this.manaWorn = worn;
    return { hpMax: fullAt(this.hp, hpMax), manaMax: fullAt(this.mana, manaMax) };
  }

  reset(): void {
    this.hp = null;
    this.mana = null;
    this.hpWorn = null;
    this.manaWorn = null;
  }
}

/** A pack nobody has listed says nothing about what changed. */
function changed(was: string | null, now: string | null): boolean {
  return was !== null && now !== null && was !== now;
}

function fullAt(figure: Figure | null, max: number | null): number | null {
  return figure === null ? max : figure.max - figure.added;
}

function follow(
  was: Figure | null,
  value: number | null,
  max: number | null,
  changedGear: boolean
): Figure | null {
  if (value === null || max === null) return null;
  if (was === null) return { value, max, added: 0 };
  const rise = changedGear ? max - was.max : 0;
  // Health rises with its maximum, so the gear left none of that missing. On a
  // fall, what went with it may be a fight's damage and stays missing.
  const followed = rise > 0 ? Math.max(0, value - was.value) : 0;
  const missing = Math.max(0, max - value);
  return { value, max, added: Math.min(missing, Math.max(0, was.added + rise - followed)) };
}
