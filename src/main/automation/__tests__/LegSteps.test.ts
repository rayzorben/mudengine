import { describe, expect, it } from 'vitest';

import { LegSteps } from '../LegSteps';

describe('steps each leg of a loop took', () => {
  it('counts arrivals between one stop left and the next', () => {
    const legs = new LegSteps();
    legs.leaving(0, 10);
    expect(legs.steps).toEqual([]);
    legs.leaving(1, 12);
    legs.leaving(2, 15);
    expect(legs.steps.sort()).toEqual([2, 3]);
  });

  it('keeps the least seen, so a rest next door does not lengthen the leg', () => {
    const legs = new LegSteps();
    legs.leaving(0, 0);
    legs.leaving(1, 4);
    legs.leaving(0, 6);
    legs.leaving(1, 8);
    expect(legs.steps.sort()).toEqual([2, 2]);
  });

  it('does not count to a stop that was given up on', () => {
    const legs = new LegSteps();
    legs.leaving(0, 0);
    legs.lost();
    legs.leaving(2, 9);
    expect(legs.steps).toEqual([]);
    // Positive control: the next leg, from a stop stood on, is counted.
    legs.leaving(3, 11);
    expect(legs.steps).toEqual([2]);
  });

  it('forgets a loop that was replaced', () => {
    const legs = new LegSteps();
    legs.leaving(0, 0);
    legs.leaving(1, 2);
    legs.reset();
    expect(legs.steps).toEqual([]);
  });
});
