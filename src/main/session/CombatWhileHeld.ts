/**
 * Auto-combat on while a run is held where it stands (Ray, 2026-11-30: a
 * constrictor's coils held Soul in the Abandoned Temple among a dozen snakes,
 * with the run's auto-combat off, and he stood there taking bites). Run it
 * turns the switch off to get past fights; a held character cannot walk
 * past the fight, so it fights until the hold passes and the run goes on with
 * the switch off again. Every condition a walk waits out does this, not only
 * being held (Ray, 2026-12-06: Festus stood afraid among terror beasts on a
 * run). Reads the character's stated conditions, not the walk's one hold
 * slot, which a falling health bar takes first. A walk holding for the fight
 * re-asks within a beat (`Holds.reaskAfter`), so it steps on once it is off.
 * See `mudengine-automation` › `parts/combat.md` › *Auto-combat off is off*.
 */
import type { HeldSwitchPort } from '../../shared/automationSwitches';
import type { CharacterState } from '../../shared/character';
import { t } from '../app/i18n';

export interface CombatWhileHeldEvents {
  /** Whether a run under way turned auto-combat off and has not given it back (`Travel.combatHeldOff`). */
  owedByRun(): boolean;
  /** Whether a route is being walked right now (`Walker.walking`). */
  walking(): boolean;
  /** Whether a walk waits where it stands for a condition this state has (`afflictionHolding`). */
  waitsOut(state: CharacterState): boolean;
  switches: Pick<HeldSwitchPort, 'on' | 'set'>;
  notice(message: string): void;
}

export class CombatWhileHeld {
  /** Auto-combat was turned on here for the hold, and is the run's to have off again. */
  private turnedOn = false;

  constructor(private readonly events: CombatWhileHeldEvents) {}

  /** A run turned the switch off just now: whatever an earlier run's hold did is spent. */
  runStarted(): void {
    this.turnedOn = false;
  }

  /** Each state: on while a running run waits a condition out, off again once it has passed. */
  onCharacter(state: CharacterState): void {
    const { switches } = this.events;
    // A run that gave the switch back (`Travel.walkEnded`) leaves it on, waiting or not.
    if (!this.events.owedByRun()) {
      this.turnedOn = false;
      return;
    }
    if (this.events.waitsOut(state)) {
      if (this.turnedOn || !this.events.walking() || switches.on('combat')) return;
      this.turnedOn = true;
      this.events.notice(t('automation.combat.onWhileWaiting'));
      switches.set('combat', true);
      return;
    }
    // A run paused under the condition keeps it on until it walks again.
    if (!this.turnedOn || !this.events.walking()) return;
    this.turnedOn = false;
    // The player's own Off during the wait is left as it is.
    if (!switches.on('combat')) return;
    this.events.notice(t('automation.combat.offAfterWaiting'));
    switches.set('combat', false);
  }
}
