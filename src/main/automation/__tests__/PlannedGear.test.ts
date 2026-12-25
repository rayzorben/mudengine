import { describe, expect, it } from 'vitest';

import { PlannedGear } from '../PlannedGear';

const HAT = "wear dented wizard's hat";
const BOOTS = 'wear plate boots';

describe('the gear commands a later plan leaves out', () => {
  it('answers each one still waiting once, and wants it no more', () => {
    const planned = new PlannedGear();
    planned.replan([HAT, BOOTS], 0);
    planned.queued(HAT, 10);
    planned.queued(BOOTS, 10);
    expect(planned.wants(HAT)).toBe(true);
    expect(planned.replan([BOOTS], 5)).toEqual([HAT]);
    expect(planned.wants(HAT)).toBe(false);
    expect(planned.replan([BOOTS], 6)).toEqual([]);
  });

  it('leaves out one that went, and one the queue let expire', () => {
    const planned = new PlannedGear();
    planned.queued(HAT, 10);
    planned.queued(BOOTS, 10);
    planned.sent(HAT);
    expect(planned.replan([], 10)).toEqual([]);
  });

  /* A half-typed line holds the queue, and the set asks again on every status line. */
  it('answers one asked for again past its first expiry, and nothing it never queued', () => {
    const planned = new PlannedGear();
    planned.queued(HAT, 10);
    planned.extended(HAT, 25);
    planned.extended(BOOTS, 25);
    expect(planned.replan([], 15)).toEqual([HAT]);
  });
});
