/**
 * Auto-combat on for the fight a fetch needs, and off again after it (Ray,
 * 2026-12-20: the stone hand from the saracen commander). A way that needs
 * an item a monster drops was refused with auto-combat off; the fetch now
 * turns the switch on for the fight and gives it back when the errand ends.
 * After the route panel's Walk it the switch stays on for the walk, since
 * walking is moving with auto-combat on. The player's own Off during the
 * fetch is left as it is. See `mudengine-automation` › `parts/errands.md`.
 */
import type { HeldSwitchPort } from '../../shared/automationSwitches';
import { t } from '../app/i18n';

export interface CombatForFetchEvents {
  switches: Pick<HeldSwitchPort, 'on' | 'set'>;
  notice?(message: string): void;
}

export class CombatForFetch {
  /** Auto-combat was turned on here for a fetch, and is the errand's to give back. */
  private lent = false;
  /** The errand was started by the route panel's Walk it, which walks the way with auto-combat on. */
  private walkIt = false;

  constructor(private readonly events: CombatForFetchEvents) {}

  /** An errand starts; `walkIt` where the route panel's Walk it pressed it. */
  begin(walkIt: boolean): void {
    this.walkIt = walkIt;
  }

  /** Whether the switch is lent and stays on once Walk it's way is walked. */
  get keepsForWalk(): boolean {
    return this.lent && this.walkIt;
  }

  /** A fetch needs `mob` killed for `item`: auto-combat on where it is off, said. */
  lend(mob: string, item: string): void {
    const { switches } = this.events;
    if (this.lent || switches.on('combat')) return;
    this.lent = true;
    this.events.notice?.(t('automation.collect.combatOnFor', { mob, item }));
    switches.set('combat', true);
  }

  /** The errand is over: off again where it was turned on here, unless Walk it's way was just `walked`. */
  giveBack(walked: boolean): void {
    if (!this.lent) return;
    this.lent = false;
    const { switches } = this.events;
    if (!switches.on('combat')) return;
    if (walked && this.walkIt) {
      this.events.notice?.(t('automation.collect.combatKeptForWalk'));
      return;
    }
    this.events.notice?.(t('automation.collect.combatOffAfter'));
    switches.set('combat', false);
  }

  /** A session reset: the dial turns every held switch back on, so there is nothing to give back. */
  forget(): void {
    this.lent = false;
    this.walkIt = false;
  }
}
