/**
 * Auto-combat turned on for one fight the client was sent to have, and off
 * again after it: an item fetch's (`CombatForFetch`) and a quest's kill step
 * (`QuestRunner`). Nothing is turned on where the switch is already on, and
 * the player's own Off during the fight is left as it is. See
 * `mudengine-automation` › `parts/errands.md`.
 */
import type { HeldSwitchPort } from '../../shared/automationSwitches';

export interface LentCombatEvents {
  switches: Pick<HeldSwitchPort, 'on' | 'set'>;
  notice?(message: string): void;
}

export class LentCombat {
  private turnedOn = false;

  constructor(private readonly events: LentCombatEvents) {}

  /** Auto-combat was turned on here and has not been given back. */
  get lent(): boolean {
    return this.turnedOn;
  }

  /** On for the fight where it is off, saying `why`. */
  lend(why: string): void {
    const { switches } = this.events;
    if (this.turnedOn || switches.on('combat')) return;
    this.turnedOn = true;
    this.events.notice?.(why);
    switches.set('combat', true);
  }

  /** The fight is over: off again where it was turned on here, saying `why`; `keep` leaves it on. */
  giveBack(why: string, keep = false): void {
    if (!this.turnedOn) return;
    this.turnedOn = false;
    const { switches } = this.events;
    if (!switches.on('combat')) return;
    this.events.notice?.(why);
    if (!keep) switches.set('combat', false);
  }

  /** A session reset: the dial turns every held switch back on, so there is nothing to give back. */
  forget(): void {
    this.turnedOn = false;
  }
}
