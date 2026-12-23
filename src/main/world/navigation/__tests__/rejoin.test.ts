import { describe, expect, it } from 'vitest';
import { nearestAhead, roomsAhead, type RejoinRealm } from '../rejoin';
import type { RouteStep } from '../../../../shared/world';

const step = (from: string, to: string): RouteStep =>
  ({ from, to, direction: 'n', command: 'n', name: to, requirement: null }) as RouteStep;

// 1/1 to 1/4, passing 1/2 twice: in at step 1, out again at step 3.
const steps = [step('1/1', '1/2'), step('1/2', '1/3'), step('1/3', '1/2'), step('1/2', '1/4')];

/** A realm whose sweep prices each room as given, and reaches no other. */
const priced = (costs: Record<string, number>): RejoinRealm => ({
  sweep: (_from, rooms) =>
    new Map([...rooms].flatMap((room) => (room in costs ? [[room, { cost: costs[room]! }]] : [])))
});

describe('the rooms ahead on a chosen route', () => {
  it('names each room a step starts from, the earlier step for a room passed twice, and the end', () => {
    expect([...roomsAhead(steps, 1)]).toEqual([
      ['1/2', 1],
      ['1/3', 2],
      ['1/4', 4]
    ]);
  });

  it('leaves out the steps already walked', () => {
    expect([...roomsAhead(steps, 3)]).toEqual([
      ['1/2', 3],
      ['1/4', 4]
    ]);
  });
});

describe('the nearest room ahead', () => {
  const ahead = roomsAhead(steps, 0);

  it('is the room stood in where it is on the route, without a sweep', () => {
    const unswept: RejoinRealm = {
      sweep: () => {
        throw new Error('swept');
      }
    };
    expect(nearestAhead(unswept, '1/3', ahead, {})).toEqual({ room: '1/3', at: 2 });
  });

  it('is the cheapest to reach from here, never the cheapest to the end', () => {
    expect(nearestAhead(priced({ '1/1': 5, '1/3': 2, '1/4': 9 }), '9/9', ahead, {})).toEqual({
      room: '1/3',
      at: 2
    });
  });

  it('takes the later room on a tie', () => {
    expect(nearestAhead(priced({ '1/1': 4, '1/4': 4 }), '9/9', ahead, {})).toEqual({
      room: '1/4',
      at: 4
    });
  });

  it('is none where no room of the route is reached', () => {
    expect(nearestAhead(priced({}), '9/9', ahead, {})).toBeNull();
  });
});
