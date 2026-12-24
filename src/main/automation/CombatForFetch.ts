/**
 * Auto-combat on for the fight a fetch needs, and off again after it (Ray,
 * 2026-12-20: the stone hand from the saracen commander). A way that needs
 * an item a monster drops was refused with auto-combat off; the fetch now
 * turns the switch on for the fight and gives it back when the errand ends.
 * After the route panel's Walk it the switch stays on for the walk, since
 * walking is moving with auto-combat on. The player's own Off during the
 * fetch is left as it is. See `mudengine-automation` › `parts/errands.md`.
 */
import { t } from '../app/i18n';
import { LentCombat, type LentCombatEvents } from './LentCombat';

export class CombatForFetch {
  private readonly combat: LentCombat;
  /** The errand was started by the route panel's Walk it, which walks the way with auto-combat on. */
  private walkIt = false;

  constructor(events: LentCombatEvents) {
    this.combat = new LentCombat(events);
  }

  /** An errand starts; `walkIt` where the route panel's Walk it pressed it. */
  begin(walkIt: boolean): void {
    this.walkIt = walkIt;
  }

  /** Whether the switch is lent and stays on once Walk it's way is walked. */
  get keepsForWalk(): boolean {
    return this.combat.lent && this.walkIt;
  }

  /** A fetch needs `mob` killed for `item`: auto-combat on where it is off, said. */
  lend(mob: string, item: string): void {
    this.combat.lend(t('automation.collect.combatOnFor', { mob, item }));
  }

  /** The errand is over: off again where it was turned on here, unless Walk it's way was just `walked`. */
  giveBack(walked: boolean): void {
    const keep = walked && this.walkIt;
    this.combat.giveBack(
      keep ? t('automation.collect.combatKeptForWalk') : t('automation.collect.combatOffAfter'),
      keep
    );
  }

  forget(): void {
    this.combat.forget();
    this.walkIt = false;
  }
}
