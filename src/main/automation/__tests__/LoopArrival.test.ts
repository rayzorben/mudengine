import { describe, expect, it, vi } from 'vitest';

import { tuning } from '../../app/tuning';
import { LoopArrival, type ArrivalPlanner } from '../LoopArrival';
import type { Loop } from '../../../shared/loops';

/*
 * A stop's walk is planned once and kept. One still being planned off the
 * thread was kept as *no way*, so a boss loop never left early for that stop.
 */
describe('how long before its clock a lap leaves for a stop', () => {
  const loop = {
    name: 'Bosses',
    byRefill: true,
    stops: [{ room: '1/1' }, { room: '1/2', every: 60 }]
  } as unknown as Loop;

  function rig(answer: ReturnType<ArrivalPlanner['stepsTo']>) {
    const arrival = new LoopArrival();
    const stepsTo = vi.fn(() => answer);
    const lead = (): number | null =>
      arrival.timing(loop, 0, new Map(), 0, { stepsTo, standsAt: () => true })?.lead?.(1) ?? null;
    return { arrival, stepsTo, lead };
  }
  const four = 4 * tuning().hunting.stepMs;

  it('keeps a walk planned off the thread as it comes, for the next visit', async () => {
    const { stepsTo, lead } = rig(Promise.resolve(4));
    // The clocks are read once a visit: the lap leaves without it this time.
    expect(lead()).toBeNull();
    await Promise.resolve();
    expect(lead()).toBe(four);
    expect(stepsTo).toHaveBeenCalledTimes(1);
  });

  it('asks again for one that could not be planned, and keeps none for a loop started over', async () => {
    const failed = rig(Promise.resolve(undefined));
    failed.lead();
    await Promise.resolve();
    failed.lead();
    expect(failed.stepsTo).toHaveBeenCalledTimes(2);
    const over = rig(Promise.resolve(4));
    over.lead();
    over.arrival.reset();
    await Promise.resolve();
    expect(over.lead()).toBeNull();
  });
});
