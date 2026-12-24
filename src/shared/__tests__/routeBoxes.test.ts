import { describe, expect, it } from 'vitest';

import { inWindow, type LocalMap } from '../map';
import { routeBoxes } from '../routeBoxes';
import type { PageMaps } from '../routeLegs';
import type { Route, RouteStep } from '../world';
import { flatCells } from './flatCells';

const step = (from: number, to: number, direction = 'e', command = direction): RouteStep => ({
  from: `1/${from}`,
  to: `1/${to}`,
  direction: direction as RouteStep['direction'],
  command,
  name: `Room ${to}`,
  requirement: null,
  dark: false
});
const route = (steps: RouteStep[], blocked = false): Route => ({
  steps,
  cost: steps.length,
  blocked
});

/* Rows of rooms, a hundred to a region: 1 to 40, 101 to 140, 201 to 240. */
const placed = (centre: string): LocalMap => {
  const number = Number(centre.split('/')[1]);
  const first = Math.floor(number / 100) * 100 + 1;
  return {
    centre,
    cells: flatCells(
      Array.from({ length: 40 }, (_, at) => ({
        id: `1/${first + at}`,
        name: 'Hall',
        gx: first + at - number,
        gy: 0,
        exits: ['e', 'w'] as const,
        vertical: null,
        shop: false,
        lair: false
      })).map((cell) => ({ ...cell, exits: [...cell.exits] }))
    ),
    dropped: 0,
    placed: 40,
    extent: { minX: first - number, maxX: first - number + 39, minY: 0, maxY: 0 }
  };
};
const maps: PageMaps = {
  placed,
  window: (centre, area) => {
    const map = placed(centre);
    return { ...map, cells: map.cells.filter((cell) => inWindow(area, cell.gx, cell.gy)) };
  }
};
const cut = (steps: RouteStep[]) => routeBoxes(route(steps), steps[0]!.from, maps, 3);
const rooms = (steps: RouteStep[]) => [steps[0]!.from, ...steps.map((each) => each.to)];

describe('a route cut into boxes', () => {
  it('keeps a walk through one region in one box, every room of it with its step', () => {
    const steps = Array.from({ length: 30 }, (_, at) => step(at + 1, at + 2));
    const boxes = cut(steps);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.floors[0]?.runs).toEqual([{ from: 0, rooms: rooms(steps) }]);
  });

  it('starts a box at a portal, and another going back, in the order walked', () => {
    const steps = [
      step(5, 6),
      step(6, 101, 'portal', 'go vortex'),
      step(101, 102),
      step(102, 7, 'portal', 'go vortex'),
      step(7, 8)
    ];
    const boxes = cut(steps);
    expect(boxes.map((box) => box.entry?.command ?? null)).toEqual([
      null,
      'go vortex',
      'go vortex'
    ]);
    expect(boxes.map((box) => box.floors[0]?.runs[0]?.from)).toEqual([0, 2, 4]);
  });

  it('starts a box at a portal onto another floor of the box it leaves', () => {
    const steps = [
      step(5, 6),
      step(6, 101, 'd'),
      step(101, 102),
      step(102, 8, 'portal', 'go vortex'),
      step(8, 9)
    ];
    const boxes = cut(steps);
    expect(boxes.map((box) => box.entry?.command ?? null)).toEqual([null, 'go vortex']);
    expect(boxes[0]?.floors).toHaveLength(2);
  });

  it('puts floors joined by ways up and down in one box, by level, and comes back to one', () => {
    const steps = [
      step(5, 101, 'd'),
      step(101, 102),
      step(102, 201, 'd'),
      step(201, 102, 'u'),
      step(102, 101, 'w'),
      step(101, 5, 'u')
    ];
    const boxes = cut(steps);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.floors.map((floor) => floor.level)).toEqual([0, -1, -2]);
    expect(boxes[0]?.floors.map((floor) => floor.runs.length)).toEqual([2, 2, 1]);
  });

  it('keeps a typed exit into a room of the same map in the box', () => {
    expect(cut([step(5, 6), step(6, 7, 'e', 'go path'), step(7, 8)])).toHaveLength(1);
  });

  it('sends the map round the way, and says which of it the way spans', () => {
    const [floor] = cut([step(10, 11), step(11, 12)])[0]!.floors;
    expect(floor?.walked).toEqual({ minX: 0, maxX: 2, minY: 0, maxY: 0 });
    expect(floor?.map.cells.map((cell) => cell.id)).toEqual(
      [7, 8, 9, 10, 11, 12, 13, 14, 15].map((room) => `1/${room}`)
    );
  });

  it('cuts a way a gate keeps the character off, and nothing for a refusal', () => {
    expect(routeBoxes(route([step(1, 2)], true), '1/1', maps, 3)).toHaveLength(1);
    expect(routeBoxes(route([], true), '1/1', maps, 3)).toEqual([]);
  });
});
