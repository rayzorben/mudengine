/**
 * The end of a fight whose kill paid nothing, which the server never prints.
 *
 * A kill prints the death sentence, `You gain N experience.` and `*Combat
 * Off*`. MajorMUD leaves out both lines behind the sentence where the kill pays
 * nothing: the obsidian statue's (0 experience in the realm data) left Rayzor
 * in a fight with nobody, and the route south stood at its gate until it gave
 * up (OCI `2026-12-28_03-25-28_rayzor_cleric`, 05:05:58 and 05:12:53). So does
 * a party's kill whose share is nothing (`2026-12-27_20-02-01_yin`, 21:01:14).
 *
 * A monster the message table has no death for prints the blow and nothing
 * else: the floating key (1 health, no experience) held Soul's loop and three
 * walks (OCI `2027-01-01_03-27-26_soul`, 05:42:14 and 05:44:14).
 */
import type { CharacterState } from '../../shared/character';
import { DeathBook } from '../../shared/death-messages';
import { mobKey, type WorldMob, type WorldSpell } from '../../shared/world';
import { tuning } from '../app/tuning';

/** What a fight asks of the realm's own rows. */
export interface FightRealm {
  /** The realm's spell row by id, to know an area spell's landing (`areaLanding`); null without a realm. */
  spellById(id: number): WorldSpell | null;
  /** Whether the realm says killing this monster pays no experience; false where it does not say. */
  paysNothing(name: string): boolean;
  /** The health of a monster whose death prints no line at all; null for any other, or where it is not known. */
  unsaidHealth(name: string): number | null;
}

/** What an end no line printed was read from: one blow for its whole health, or the room's `Also here:`. */
export type UnsaidEnd = { by: 'blow'; damage: number; health: number } | { by: 'listing' };

/** The death sentences that say which deaths print a line, and who is told of one that printed none. */
export interface UnsaidEnds {
  readonly deaths: DeathBook;
  told(mob: string, end: UnsaidEnd): void;
}

export const NO_UNSAID_ENDS: UnsaidEnds = { deaths: new DeathBook(), told: () => {} };

/** The realm's tables a fight reads, which `WorldGraph` is. */
interface RealmRows {
  spellById(id: number): WorldSpell | null;
  mobAsPrinted(name: string): Pick<WorldMob, 'name' | 'avoid' | 'hp'> | undefined;
}

export const fightRealm = (world: RealmRows | undefined, deaths: DeathBook): FightRealm => ({
  spellById: (id) => world?.spellById(id) ?? null,
  paysNothing: (name) => world?.mobAsPrinted(name)?.avoid === 'no-experience',
  unsaidHealth: (name) => {
    const row = world?.mobAsPrinted(name);
    // An empty book says nothing about which monsters have a sentence.
    if (row?.avoid !== 'no-experience' || row.hp <= 0 || deaths.size === 0) return null;
    return deaths.says(row.name) ? null : row.hp;
  }
});

/**
 * The fight's target, where `Also here:` has just let go of it and names
 * somebody else, so the room is not too dark to list anyone. Enter after Enter
 * printed `Also here: Rayzor, Yang.` with the floating key dead, and the fight
 * went on.
 */
export function targetUnlisted(was: CharacterState, now: CharacterState): string | null {
  const target = now.combat.target;
  if (target === null || !now.inCombat || now.room.occupants.length === 0) return null;
  const key = mobKey(target);
  const lists = (s: CharacterState): boolean =>
    s.room.occupants.some((who) => mobKey(who.name) === key);
  return lists(was) && !lists(now) ? key : null;
}

export class UnpaidKill {
  /** When the fight counts as over, unless a line says otherwise first; null with nothing owed. */
  private over: number | null = null;
  /** The dead monster's key, until one of its name swings again. */
  private dead: string | null = null;
  /** The target the room no longer lists, while it has a round to show it is there; else null. */
  private missing: string | null = null;

  /**
   * This character's target, `key`, died at `at`, by its sentence. At once where the
   * realm says it pays nothing; otherwise the fight has a round to show it goes on.
   */
  fell(key: string, at: number, paysNothing: boolean): void {
    this.dead = key;
    this.missing = null;
    this.over = paysNothing ? at : at + tuning().parse.unpaidKillMs;
  }

  /** The room no longer lists this character's target, `key`: it has a round to swing or be swung at. */
  unlisted(key: string, at: number): void {
    this.fell(key, at, false);
    this.missing = key;
  }

  /** The experience came, the server ended or opened a fight, or this character swung again. */
  answered(): void {
    this.over = null;
    this.missing = null;
  }

  /** A monster of this name swung: a namesake of the dead one is in the fight, or the missing one is here. */
  swung(key: string): void {
    if (key === this.missing) this.answered();
    if (key === this.dead) this.dead = null;
  }

  /**
   * The attackers the fight's end leaves. One entry stands for a name, so with
   * a namesake still in the room the dead monster's own blows keep it there.
   */
  left(attackers: readonly string[]): string[] {
    return attackers.filter((name) => mobKey(name) !== this.dead);
  }

  /** Whether the fight is over by `at`, once, and the target the room no longer lists where that said so. */
  lapsed(at: number): { missing: string | null } | null {
    if (this.over === null || at < this.over) return null;
    const { missing } = this;
    this.answered();
    return { missing };
  }
}
