import { describe, expect, it } from 'vitest';

import {
  BOX,
  carriedAlong,
  cutBoxes,
  fitBoxes,
  floorNames,
  layBoxes,
  linesOf,
  pageOfStep,
  pagesAlong,
  spotsOf,
  stepAt
} from '../routeBoxes';
import { flatCells } from '@shared/__tests__/flatCells';
import type { BoxFloor, RouteBox } from '@shared/routeBoxes';
import type { RouteStep } from '@shared/world';

const sizes = { least: 12, usual: 14, most: 56, margin: 9 };

const step = (direction: string, command = direction): RouteStep =>
  ({ from: 'a', to: 'b', direction, command, name: 'Hall' }) as RouteStep;

/** A floor of `wide` by `high` rooms, the way going along its top and down its last column. */
const floor = (
  id: string,
  from: number,
  wide: number,
  high: number,
  over: Partial<BoxFloor> & { name?: string } = {}
): BoxFloor => {
  const { name = 'Hall', ...rest } = over;
  const cells = flatCells(
    Array.from({ length: wide * high }, (_, at) => ({
      id: `${id}/${at + 1}`,
      name,
      gx: at % wide,
      gy: Math.floor(at / wide),
      exits: [],
      vertical: null,
      shop: false,
      lair: false
    }))
  );
  const at = (x: number, y: number) => `${id}/${y * wide + x + 1}`;
  const rooms = [
    ...Array.from({ length: wide }, (_, x) => at(x, 0)),
    ...Array.from({ length: high - 1 }, (_, y) => at(wide - 1, y + 1))
  ];
  const window = { minX: 0, maxX: wide - 1, minY: 0, maxY: high - 1 };
  return {
    map: { centre: null, cells, dropped: 0, placed: cells.length, extent: window },
    walked: window,
    level: 0,
    runs: [{ from, rooms }],
    ...rest
  };
};
const vortex = step('portal', 'go vortex');
/** A way of `count` boxes ten rooms wide, a vortex between each. */
const way = (count: number): { boxes: RouteBox[]; steps: RouteStep[] } => ({
  boxes: Array.from({ length: count }, (_, at) => ({
    entry: at === 0 ? null : vortex,
    floors: [floor(String(at + 1), at * 10, 10, 1)]
  })),
  steps: Array.from({ length: count * 10 - 1 }, (_, at) => (at % 10 === 9 ? vortex : step('e')))
});

describe('the route map’s boxes', () => {
  it('go left to right in walking order, none over another', () => {
    const { boxes, steps } = way(5);
    const strip = layBoxes(cutBoxes(boxes, steps, 12, 400), 14, 2, 400);
    expect(strip.boxes.map(({ box }) => box.from)).toEqual([0, 10, 20, 30, 40]);
    for (const [at, box] of strip.boxes.slice(1).entries()) {
      const before = strip.boxes[at]!;
      expect(box.x).toBe(before.x + before.width + BOX.gutter);
    }
  });

  it('are drawn as large as the window lets all of them be', () => {
    const { boxes, steps } = way(2);
    const narrow = fitBoxes(boxes, steps, { width: 700, height: 500 }, sizes);
    const wide = fitBoxes(boxes, steps, { width: 1400, height: 500 }, sizes);
    expect(wide.scale).toBeGreaterThan(narrow.scale);
    expect(layBoxes(wide.boxes, wide.scale, wide.margin, 500).width).toBeLessThanOrEqual(1400);
  });

  it('keep every box inside the window’s height', () => {
    const boxes: RouteBox[] = [{ entry: null, floors: [floor('1', 0, 4, 60)] }];
    const steps = Array.from({ length: 62 }, () => step('s'));
    const plan = fitBoxes(boxes, steps, { width: 900, height: 400 }, sizes);
    expect(plan.boxes.length).toBeGreaterThan(1);
    expect(plan.boxes.map((box) => box.entry)).toEqual([
      'start',
      ...plan.boxes.slice(1).map(() => 'carry')
    ]);
    // Each part starts in the room the last one ended in, and none of the way is lost.
    for (const [at, box] of plan.boxes.slice(1).entries()) {
      expect(box.from).toBe(plan.boxes[at]!.to);
    }
    expect(plan.boxes.at(-1)?.to).toBe(62);
    const strip = layBoxes(plan.boxes, plan.scale, plan.margin, 400);
    for (const box of strip.boxes) expect(box.height).toBeLessThanOrEqual(400);
  });
});

describe('floors in one box', () => {
  const tower: RouteBox[] = [
    {
      entry: null,
      floors: [
        floor('1', 0, 3, 2),
        floor('2', 4, 3, 2, { level: -1 }),
        floor('3', 8, 3, 2, { level: 1, name: 'Tower, Roof' })
      ]
    }
  ];
  const steps = [
    ...Array.from({ length: 3 }, () => step('e')),
    { ...step('d'), from: '1/6', to: '2/1' },
    ...Array.from({ length: 3 }, () => step('e')),
    { ...step('u', 'go ladder'), from: '2/6', to: '3/1' },
    ...Array.from({ length: 3 }, () => step('e'))
  ];

  it('stack flat with the highest at the top, each under its name', () => {
    const [box] = layBoxes(cutBoxes(tower, steps, 12, 600), 14, 2, 600).boxes;
    const down = [...box!.floors].sort((a, b) => a.panel.y - b.panel.y);
    expect(down.map(({ floor: { level } }) => level)).toEqual([1, 0, -1]);
    expect(down.map(({ title }) => title)).toEqual(['Tower', 'Hall 1', 'Hall 2']);
    for (const [at, each] of down.slice(1).entries()) {
      expect(each.panel.y).toBe(down[at]!.panel.y + down[at]!.panel.height + BOX.stairs);
    }
  });

  it('are joined by an arrow for each way the stairs are taken', () => {
    const { stairs, links } = linesOf(layBoxes(cutBoxes(tower, steps, 12, 600), 14, 2, 600), steps);
    expect(stairs.flatMap(({ ways }) => ways).sort()).toEqual(['d', 'u']);
    expect(stairs.map(({ command }) => command).sort()).toEqual(['go ladder', null]);
    expect(links).toEqual([]);
  });

  it('are a box each where no two fit together, saying up or down', () => {
    const drawn = cutBoxes(tower, steps, 12, 160);
    expect(drawn.map((box) => box.entry)).toEqual(['start', 'down', 'up']);
  });

  it('are as many to a box as its height holds, where a climb is too tall for one', () => {
    const climb = Array.from({ length: 20 }, (_, at) => ({
      ...step('u'),
      from: `${at}/1`,
      to: `${at + 1}/1`
    }));
    const stairwell: RouteBox[] = [
      { entry: null, floors: climb.map((_, at) => floor(`${at}`, at, 1, 1, { level: at })) }
    ];
    const drawn = cutBoxes(stairwell, climb, 12, 590);
    expect(drawn.map(({ floors }) => floors.length)).toEqual([8, 8, 4]);
    expect(drawn.map(({ entry }) => entry)).toEqual(['start', 'up', 'up']);
    expect(drawn.map(({ from, to }) => [from, to])).toEqual([
      [0, 7],
      [8, 15],
      [16, 19]
    ]);
    const strip = layBoxes(drawn, 12, 2, 590);
    for (const box of strip.boxes) expect(box.height).toBeLessThanOrEqual(590);
    const { stairs, links } = linesOf(strip, climb);
    expect(stairs).toHaveLength(17);
    expect(links.map(({ entry }) => entry)).toEqual(['up', 'up']);
  });

  it('keep a floor the way comes back to once in a box, with both its runs', () => {
    const [ground, up] = [floor('1', 0, 2, 1), floor('2', 2, 2, 1, { level: 1 })];
    const back = floor('3', 6, 1, 9, { level: -1 });
    const twice = { ...ground, runs: [...ground.runs, { from: 4, rooms: ['1/1', '1/2'] }] };
    const there = [step('e'), step('u'), step('e'), step('d'), step('e'), step('d')];
    const drawn = cutBoxes([{ entry: null, floors: [twice, up, back] }], there, 12, 200);
    expect(drawn[0]!.floors.map(({ runs }) => runs.map(({ from }) => from))).toEqual([[0, 4], [2]]);
    expect(drawn.map(({ entry }) => entry)).toEqual(['start', 'down']);
  });

  it('stack the next floor on the last part of one that was cut', () => {
    const [shaft, loft] = [floor('1', 0, 1, 40), floor('2', 40, 1, 1, { level: 1 })];
    const there = Array.from({ length: 40 }, (_, at) => step(at === 39 ? 'u' : 's'));
    const drawn = cutBoxes([{ entry: null, floors: [shaft, loft] }], there, 12, 400);
    expect(drawn.map(({ entry }) => entry)).toEqual(['start', 'carry']);
    expect(drawn[1]!.from).toBe(drawn[0]!.to);
    expect(drawn[1]!.floors).toHaveLength(2);
    for (const box of layBoxes(drawn, 12, 2, 400).boxes)
      expect(box.height).toBeLessThanOrEqual(400);
  });

  it('are named by the rooms walked, and numbered only where a name comes up twice', () => {
    expect(floorNames([floor('1', 0, 2, 1), floor('2', 2, 2, 1, { name: 'Cave, North' })])).toEqual(
      ['Hall', 'Cave']
    );
  });
});

describe('the lines over the boxes', () => {
  it('lead from the last room of a box to the first of the next, with the command', () => {
    const { boxes, steps } = way(2);
    const strip = layBoxes(cutBoxes(boxes, steps, 12, 400), 14, 2, 400);
    const { links } = linesOf(strip, steps);
    expect(links).toHaveLength(1);
    expect(links[0]?.command).toBe('go vortex');
    const { first, last } = spotsOf(strip);
    expect(links[0]?.points[0]).toEqual({ x: last.get(9)!.x, y: last.get(9)!.y });
    expect(links[0]?.tip.x).toBe(strip.boxes[1]?.x);
    expect(links[0]?.points.at(-1)!.x).toBeLessThan(first.get(10)!.x);
  });

  it('join a typed exit between two rooms of one floor, which has no corridor', () => {
    const boxes: RouteBox[] = [{ entry: null, floors: [floor('1', 0, 3, 1)] }];
    const steps = [step('e'), step('e', 'go path')];
    const { hops } = linesOf(layBoxes(cutBoxes(boxes, steps, 12, 400), 14, 2, 400), steps);
    expect(hops.map(({ command }) => command)).toEqual(['go path']);
  });
});

describe('paging along the boxes', () => {
  const { boxes, steps } = way(8);
  const strip = layBoxes(cutBoxes(boxes, steps, 12, 400), 14, 2, 400);

  it('starts each page on the box the last one cut off, whole at the left', () => {
    const width = 1000;
    const pages = pagesAlong(strip, width);
    expect(pages.length).toBeGreaterThan(1);
    for (const [index, at] of pages.slice(1).entries()) {
      const before = pages[index]! + width;
      const cut = strip.boxes.find((box) => box.x + box.width > before)!;
      expect(at).toBe(cut.x - BOX.edge);
    }
    // Between them every box is whole on some page.
    for (const box of strip.boxes) {
      expect(pages.some((at) => at <= box.x && box.x + box.width <= at + width)).toBe(true);
    }
  });

  it('goes through a box wider than the window part by part, and ends', () => {
    const pages = pagesAlong(strip, 150);
    expect(pages).toEqual([...pages].sort((a, b) => a - b));
    expect(pages.at(-1)! + 150).toBeGreaterThanOrEqual(strip.width);
  });

  it('is one page, centred, where the window holds all of it', () => {
    expect(pagesAlong(strip, strip.width + 100)).toEqual([-50]);
  });

  it('finds the page a step is on after the window is resized', () => {
    const pages = pagesAlong(strip, 1000);
    expect(pageOfStep(strip, pages, 0)).toBe(0);
    const page = pageOfStep(strip, pages, strip.boxes.at(-1)!.box.from);
    expect(page).toBe(pages.length - 1);
  });

  it('finds its place again part of the way through a box wider than the window', () => {
    const wide = layBoxes([strip.boxes[0]!.box], 40, 2, 400);
    const pages = pagesAlong(wide, 200);
    const step = stepAt(wide, pages[2]! + BOX.edge);
    expect(step).toBeGreaterThan(0);
    expect(pageOfStep(wide, pages, step)).toBe(2);
  });

  it('keeps the place under the pointer as the rooms grow', () => {
    const larger = layBoxes(
      strip.boxes.map(({ box }) => box),
      28,
      2,
      800
    );
    const box = strip.boxes[3]!;
    const other = larger.boxes[3]!;
    expect(carriedAlong(strip, larger, box.x + box.width / 2)).toBeCloseTo(
      other.x + other.width / 2
    );
    expect(carriedAlong(strip, strip, 777)).toBeCloseTo(777);
  });
});
