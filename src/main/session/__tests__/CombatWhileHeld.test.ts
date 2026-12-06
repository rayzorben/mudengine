import { describe, expect, it } from 'vitest';

import { t } from '../../app/i18n';
import { CombatWhileHeld } from '../CombatWhileHeld';
import { EMPTY_CHARACTER, type CharacterState, type Afflictions } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { afflictionHolding, type ConditionWaits } from '../../../shared/walk';

function standing(afflictions: Partial<Afflictions> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return { ...base, afflictions: { ...base.afflictions, ...afflictions } };
}
const HELD = standing({ held: 'yes' });
const FREE = standing({ held: 'no' });

/** A run under way with auto-combat off, as `Travel.combatOffForRun` leaves it. */
function running(
  owed = true,
  combat = false,
  movement: ConditionWaits = DEFAULT_CONFIG.automation.movement
) {
  const said: string[] = [];
  const run = { owed, combat, walking: true };
  const held = new CombatWhileHeld({
    owedByRun: () => run.owed,
    walking: () => run.walking,
    waitsOut: (state) => afflictionHolding(state.afflictions, movement) !== null,
    switches: {
      on: () => run.combat,
      set: (_name, on) => {
        run.combat = on;
      }
    },
    notice: (message) => said.push(message)
  });
  return { held, said, run };
}

describe('CombatWhileHeld', () => {
  it('turns auto-combat on while a run is held and off again once it is not', () => {
    const { held, said, run } = running();
    held.onCharacter(FREE);
    expect(run.combat).toBe(false);
    held.onCharacter(HELD);
    expect(run.combat).toBe(true);
    held.onCharacter(HELD);
    held.onCharacter(FREE);
    expect(run.combat).toBe(false);
    expect(said).toEqual([
      t('automation.combat.onWhileWaiting'),
      t('automation.combat.offAfterWaiting')
    ]);
  });

  it('stays on while held whatever else holds the walk, a falling bar included', () => {
    const { held, said, run } = running();
    held.onCharacter(HELD);
    held.onCharacter({ ...HELD, vitals: { ...HELD.vitals, hp: 20, hpMax: 331 } });
    expect(run.combat).toBe(true);
    expect(said).toEqual([t('automation.combat.onWhileWaiting')]);
  });

  it('leaves a walk alone that is not a run, or a run already given back', () => {
    const notRun = running(false);
    notRun.held.onCharacter(HELD);
    expect(notRun.run.combat).toBe(false);
    expect(notRun.said).toEqual([]);
    const on = running(true, true);
    on.held.onCharacter(HELD);
    on.held.onCharacter(FREE);
    expect(on.run.combat).toBe(true);
    expect(on.said).toEqual([]);
  });

  it.each(['afraid', 'blind', 'poisoned', 'confused'] as const)(
    'fights while a run waits out being %s, as it does while held',
    (condition) => {
      const { held, said, run } = running();
      held.onCharacter(standing({ [condition]: 'yes' }));
      expect(run.combat).toBe(true);
      held.onCharacter(standing({ [condition]: 'no' }));
      expect(run.combat).toBe(false);
      expect(said).toEqual([
        t('automation.combat.onWhileWaiting'),
        t('automation.combat.offAfterWaiting')
      ]);
    }
  );

  it('stays on, said once, when one condition follows another', () => {
    const { held, said, run } = running();
    held.onCharacter(standing({ afraid: 'yes' }));
    held.onCharacter(standing({ afraid: 'no', held: 'yes' }));
    expect(run.combat).toBe(true);
    expect(said).toEqual([t('automation.combat.onWhileWaiting')]);
  });

  it('leaves it off for a condition the walk is set to go on through, or one nobody stated', () => {
    const through = { ...DEFAULT_CONFIG.automation.movement, walkWhilePoisoned: true };
    const { held, said, run } = running(true, false, through);
    held.onCharacter(standing({ poisoned: 'yes' }));
    held.onCharacter(standing({ afraid: 'unknown', diseased: 'yes' }));
    expect(run.combat).toBe(false);
    expect(said).toEqual([]);
  });

  it('does nothing for a character held with no walk under way', () => {
    const { held, run } = running();
    run.walking = false;
    held.onCharacter(HELD);
    expect(run.combat).toBe(false);
  });

  it('leaves it on when the run ends while held', () => {
    const { held, said, run } = running();
    held.onCharacter(HELD);
    run.owed = false; // `Travel.walkEnded` gave the run's switch back
    run.walking = false;
    held.onCharacter(FREE);
    expect(run.combat).toBe(true);
    expect(said).toEqual([t('automation.combat.onWhileWaiting')]);
  });

  it('fights again when a new run starts under the same hold', () => {
    const { held, said, run } = running();
    held.onCharacter(HELD);
    // Stopped and run again with no line between: `Travel.combatOffForRun`.
    run.combat = false;
    held.runStarted();
    held.onCharacter(HELD);
    expect(run.combat).toBe(true);
    expect(said).toEqual([
      t('automation.combat.onWhileWaiting'),
      t('automation.combat.onWhileWaiting')
    ]);
  });

  it('keeps it on through a pause and turns it off when the run walks again', () => {
    const { held, run } = running();
    held.onCharacter(HELD);
    run.walking = false;
    held.onCharacter(FREE);
    expect(run.combat).toBe(true);
    run.walking = true;
    held.onCharacter(FREE);
    expect(run.combat).toBe(false);
  });

  it("leaves the player's own Off during the hold as it is", () => {
    const { held, said, run } = running();
    held.onCharacter(HELD);
    run.combat = false;
    held.onCharacter(HELD);
    held.onCharacter(FREE);
    expect(run.combat).toBe(false);
    expect(said).toEqual([t('automation.combat.onWhileWaiting')]);
  });
});
