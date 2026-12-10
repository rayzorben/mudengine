import { describe, expect, it } from 'vitest';

import { WorldGraph } from '../WorldGraph';
import { sysGoWaysOf } from '../../../shared/sysGo';
import type { WorldRoom } from '../../../shared/world';

/*
 * 2026-12-09, Rayzor at 6/866 on the shipped MajorMUD world: the way to the
 * Marble Stairwell (6/924) is eight rooms through the Tomb Vaults, four of
 * them corridor rooms the barrow wights and tortured spirits wander, and the
 * walk went by `sys go sil` and the Graveyard to save those four.
 */
describe('a way out to a loop through rooms of the monsters at its stop', () => {
  const world = WorldGraph.load('resources/world/majormud.jsonl.gz');
  const stairwell = world.byId('6/924')!;
  const same = (room: WorldRoom): boolean =>
    room.wanderers !== undefined && room.wanderers.join() === stairwell.wanderers?.join();
  const walker = {
    sysGo: sysGoWaysOf('majormud', true),
    strength: 300,
    pickSkill: 300,
    own: { picklocks: 300, strength: 300 },
    // A wanderer room on the map priced at a 5% death a pass.
    runDeath: (room: WorldRoom) => (room.map === 6 && room.wanderers?.length ? 0.05 : null)
  };

  it('goes round them by sys go when they are priced', () => {
    const round = world.route('6/866', '6/924', walker);
    expect(round.steps[0]?.command).toBe('sys go sil');
  });

  it('walks through them when the walk is going to fight them anyway', () => {
    const through = world.route('6/866', '6/924', { ...walker, sought: same });
    expect(through.steps.map((step) => step.to)).toEqual([
      '6/865',
      '6/864',
      '6/863',
      '6/862',
      '6/861',
      '6/922',
      '6/923',
      '6/924'
    ]);
    // The figures stay on the step for the panel.
    expect(through.steps[0]?.runDeath).toBe(0.05);
  });
});
