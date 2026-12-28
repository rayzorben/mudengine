/**
 * The end of a fight whose kill paid nothing, which the server never prints.
 *
 * A kill prints the death sentence, `You gain N experience.` and `*Combat
 * Off*`. MajorMUD leaves out both lines behind the sentence where the kill pays
 * nothing: the obsidian statue's (0 experience in the realm data) left Rayzor
 * in a fight with nobody, and the route south stood at its gate until it gave
 * up (OCI `2026-12-28_03-25-28_rayzor_cleric`, 05:05:58 and 05:12:53). So does
 * a party's kill whose share is nothing (`2026-12-27_20-02-01_yin`, 21:01:14).
 */
import { mobKey, type WorldMob, type WorldSpell } from '../../shared/world';
import { tuning } from '../app/tuning';

/** What a fight asks of the realm's own rows. */
export interface FightRealm {
  /** The realm's spell row by id, to know an area spell's landing (`areaLanding`); null without a realm. */
  spellById(id: number): WorldSpell | null;
  /** Whether the realm says killing this monster pays no experience; false where it does not say. */
  paysNothing(name: string): boolean;
}

/** The realm's tables a fight reads, which `WorldGraph` is. */
interface RealmRows {
  spellById(id: number): WorldSpell | null;
  mobAsPrinted(name: string): Pick<WorldMob, 'avoid'> | undefined;
}

export const fightRealm = (world: RealmRows | undefined): FightRealm => ({
  spellById: (id) => world?.spellById(id) ?? null,
  paysNothing: (name) => world?.mobAsPrinted(name)?.avoid === 'no-experience'
});

export class UnpaidKill {
  /** When the fight counts as over, unless a line says otherwise first; null with nothing owed. */
  private over: number | null = null;
  /** The dead monster's key, until one of its name swings again. */
  private dead: string | null = null;

  /**
   * This character's target, `key`, died at `at`, by its sentence. At once where the
   * realm says it pays nothing; otherwise the fight has a round to show it goes on.
   */
  fell(key: string, at: number, paysNothing: boolean): void {
    this.dead = key;
    this.over = paysNothing ? at : at + tuning().parse.unpaidKillMs;
  }

  /** The experience came, the server ended or opened a fight, or this character swung again. */
  answered(): void {
    this.over = null;
  }

  /** A monster of this name swung: a namesake of the dead one is in the fight. */
  swung(key: string): void {
    if (key === this.dead) this.dead = null;
  }

  /**
   * The attackers the fight's end leaves. One entry stands for a name, so with
   * a namesake still in the room the dead monster's own blows keep it there.
   */
  left(attackers: readonly string[]): string[] {
    return attackers.filter((name) => mobKey(name) !== this.dead);
  }

  /** Whether the fight is over by `at`; true once. */
  lapsed(at: number): boolean {
    if (this.over === null || at < this.over) return false;
    this.over = null;
    return true;
  }
}
