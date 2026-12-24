import { describe, expect, it, vi } from 'vitest';

import { EMPTY_MAP } from '../../../shared/map';
import type { PageMaps } from '../../../shared/routeLegs';
import type { Route } from '../../../shared/world';
import { handleRouteBoxes } from '../routeBoxHandlers';

const way: Route = {
  steps: [
    {
      from: '1/1',
      to: '1/2',
      direction: 'e',
      command: 'e',
      name: 'Hall',
      requirement: null,
      dark: false
    }
  ],
  cost: 1,
  blocked: false
};

function ask(maps: PageMaps | null): (payload: unknown) => unknown {
  let answer: (...args: unknown[]) => unknown = () => undefined;
  handleRouteBoxes({
    transport: {
      handle: ((_channel: string, handler: typeof answer) => {
        answer = handler;
      }) as never
    },
    maps: () => maps
  });
  return (payload) => answer(0, 'yang', payload);
}

describe('the route panel’s map', () => {
  it('draws the way handed in from its own first room', () => {
    const placed = vi.fn(() => EMPTY_MAP);
    const boxes = ask({ placed, window: () => EMPTY_MAP })(way);
    expect(placed).toHaveBeenCalledWith('1/1');
    expect(boxes).toMatchObject([{ floors: [{ runs: [{ from: 0, rooms: ['1/1', '1/2'] }] }] }]);
  });

  it('answers nothing with no steps or no world data, and refuses what is not a route', () => {
    const maps = { placed: () => EMPTY_MAP, window: () => EMPTY_MAP };
    expect(ask(maps)({ ...way, steps: [] })).toEqual([]);
    expect(ask(null)(way)).toEqual([]);
    expect(() => ask(maps)({ steps: 'e' })).toThrow();
  });
});
