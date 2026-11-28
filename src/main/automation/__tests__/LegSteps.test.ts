import { describe, expect, it } from 'vitest';

import { LegSteps } from '../LegSteps';

/** The run reads `arrival` on a statline, then leaves `stop`. */
const leave = (legs: LegSteps, stop: number, arrival: number): void => {
  legs.seen(arrival);
  legs.leaving(stop);
};

describe('steps each leg of a loop took', () => {
  it('counts arrivals between one stop left and the next', () => {
    const legs = new LegSteps();
    leave(legs, 0, 10);
    expect(legs.steps).toEqual([]);
    leave(legs, 1, 12);
    leave(legs, 2, 15);
    expect(legs.steps.sort()).toEqual([2, 3]);
  });

  it('keeps the least seen, so a rest next door does not lengthen the leg', () => {
    const legs = new LegSteps();
    leave(legs, 0, 0);
    leave(legs, 1, 4);
    leave(legs, 0, 6);
    leave(legs, 1, 8);
    expect(legs.steps.sort()).toEqual([2, 2]);
  });

  it('does not count to a stop that was given up on', () => {
    const legs = new LegSteps();
    leave(legs, 0, 0);
    legs.lost();
    leave(legs, 2, 9);
    expect(legs.steps).toEqual([]);
    // Positive control: the next leg, from a stop stood on, is counted.
    leave(legs, 3, 11);
    expect(legs.steps).toEqual([2]);
  });

  /* Play pressed on a stop at arrival 340: the leg is not 342 steps from an arrival nobody read. */
  it('counts nothing from an arrival this run has not read', () => {
    const legs = new LegSteps();
    legs.leaving(0);
    leave(legs, 1, 342);
    expect(legs.steps).toEqual([]);
    leave(legs, 2, 344);
    expect(legs.steps).toEqual([2]);
  });

  it('counts nothing across a stop and a walk by hand', () => {
    const legs = new LegSteps();
    leave(legs, 0, 0);
    legs.stopped();
    legs.leaving(1);
    leave(legs, 2, 50);
    expect(legs.steps).toEqual([]);
    // Positive control: played again, the next leg is counted.
    leave(legs, 3, 53);
    expect(legs.steps).toEqual([3]);
  });

  it('forgets a loop that was replaced', () => {
    const legs = new LegSteps();
    leave(legs, 0, 0);
    leave(legs, 1, 2);
    legs.reset();
    expect(legs.steps).toEqual([]);
  });
});
