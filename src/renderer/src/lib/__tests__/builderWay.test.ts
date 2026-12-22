import { describe, expect, it } from 'vitest';

import { builderWay } from '../builderWay';
import type { MapDrawing, MapLink } from '@shared/map';

// Three rooms in a row, west to east, ten units apart; the link stored east to west.
const link = (from: string, to: string, x1: number, x2: number): MapLink =>
  ({ from, to, x1, y1: 0, x2, y2: 0, way: 'w' }) as MapLink;
const drawing = {
  nodes: [],
  links: [link('1/2', '1/1', 10, 0), link('1/3', '1/2', 20, 10)],
  width: 20,
  height: 0
} as unknown as MapDrawing;

describe("the builder's way on the map", () => {
  it('draws a corridor walked once on its middle, oriented the way it is walked', () => {
    expect(builderWay(drawing, [['1/1', '1/2', '1/3']], 1)).toEqual([
      { x1: 0, y1: 0, x2: 10, y2: 0, leg: 0, lane: 0 },
      { x1: 10, y1: 0, x2: 20, y2: 0, leg: 0, lane: 0 }
    ]);
  });

  it('draws a corridor walked both ways as two lanes, one each side', () => {
    const strokes = builderWay(
      drawing,
      [
        ['1/1', '1/2'],
        ['1/2', '1/1']
      ],
      1
    );
    expect(strokes).toEqual([
      { x1: 0, y1: 1, x2: 10, y2: 1, leg: 0, lane: 1 },
      { x1: 10, y1: -1, x2: 0, y2: -1, leg: 1, lane: 1 }
    ]);
  });

  it('leaves out a step the map draws no corridor for', () => {
    expect(builderWay(drawing, [['1/1', '1/3']], 1)).toEqual([]);
  });
});
