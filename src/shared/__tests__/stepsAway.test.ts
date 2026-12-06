import { describe, expect, it } from 'vitest';

import { nearestFirst, stepsBand, stepsShown, type StepsAway } from '../stepsAway';

describe('the steps to a found room', () => {
  it('orders nearest first and leaves ties, the unreached and the unmeasured as they came', () => {
    const rows: Array<[string, StepsAway]> = [
      ['a', 'none'],
      ['b', 7],
      ['c', null],
      ['d', 0],
      ['e', 7]
    ];
    expect(nearestFirst(rows, ([, steps]) => steps).map(([name]) => name)).toEqual([
      'd',
      'b',
      'e',
      'a',
      'c'
    ]);
  });

  it('says a short count exactly and rounds a longer one', () => {
    expect(stepsShown(20)).toEqual({ count: 20, rounded: false });
    expect(stepsShown(21)).toEqual({ count: 20, rounded: true });
    expect(stepsShown(64)).toEqual({ count: 65, rounded: true });
    expect(stepsShown(100)).toEqual({ count: 100, rounded: true });
    expect(stepsShown(268)).toEqual({ count: 270, rounded: true });
  });

  it('bands a count by how near it is', () => {
    expect([0, 1, 20, 21, 100, 101, 'none' as const].map(stepsBand)).toEqual([
      'here',
      'near',
      'near',
      'mid',
      'mid',
      'far',
      'none'
    ]);
  });
});
