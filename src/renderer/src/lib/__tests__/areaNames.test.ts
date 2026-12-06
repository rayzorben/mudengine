import { describe, expect, it } from 'vitest';

import type { MapArea } from '@shared/areas';
import { NAME_ADVANCE, placeAreaNames, type AreaNameSizes } from '../areaNames';

/*
 * The user, 2026-12-06: zoomed out, the names east of Silvermere were written
 * over each other (Gold House Room, Darkwood Forest, Green House Room).
 */

const SIZES: AreaNameSizes = {
  smallest: 6,
  px: 11,
  mediumRooms: 100,
  mediumPx: 12,
  largeRooms: 400,
  largePx: 14,
  apartPx: 420,
  cover: 0.9,
  moves: 3
};

/** An area of `rooms` rooms centred at a point in map units, `tall` units from top to bottom. */
const area = (name: string, rooms: number, x: number, y: number, tall = 0): MapArea => ({
  name,
  rooms: Array.from({ length: rooms }, (_, at) => `1/${name}-${at}`),
  x,
  y,
  top: y - tall / 2,
  bottom: y + tall / 2,
  hue: 0
});

const names = (areas: MapArea[], perRoom: number): string[] =>
  placeAreaNames(areas, perRoom, SIZES).map((placed) => placed.area.name);

describe('where the area names are written', () => {
  it('writes a name at its area, sized by how many rooms the area has', () => {
    const placed = placeAreaNames(
      [
        area('Slums', 50, 100, 200),
        area('Silvermere', 291, 900, 300),
        area('Hills', 963, 400, 900)
      ],
      10,
      SIZES
    );
    expect(placed.map(({ area: { name }, px }) => [name, px])).toEqual([
      ['Hills', 14],
      ['Silvermere', 12],
      ['Slums', 11]
    ]);
    expect(placed[0]).toMatchObject({ x: 400, y: 900, width: 5 * 14 * NAME_ADVANCE });
  });

  it('leaves out an area under the fewest rooms', () => {
    expect(names([area('Cell', 5, 0, 0)], 40)).toEqual([]);
  });

  it('lets the larger area keep its place where two names would cover each other', () => {
    // Two names on one spot, neither area tall enough to move its name.
    const both = [area('Gold House Room', 7, 100, 100), area('Darkwood Forest', 31, 100, 100)];
    expect(names(both, 40)).toEqual(['Darkwood Forest']);
  });

  it('moves the smaller name up inside its own area where that clears the larger', () => {
    const placed = placeAreaNames(
      [area('Darkwood Forest', 31, 100, 100, 200), area('Gang Houses', 50, 100, 100)],
      10,
      SIZES
    );
    expect(placed.map((name) => name.area.name)).toEqual(['Gang Houses', 'Darkwood Forest']);
    const [, moved] = placed;
    // One of its own heights, 11px and 8px of clear space, at a pixel a map unit.
    expect(moved).toMatchObject({ x: 100, y: 100 - 19 });
  });

  it('waits for a closer zoom where the area is smaller on screen than its name', () => {
    const island = [area('Island', 125, 0, 0)];
    expect(names(island, 1)).toEqual([]);
    expect(names(island, 5)).toEqual(['Island']);
  });

  it('writes one name once in a neighbourhood, and again far away', () => {
    const near = [area('Darkwood Forest', 977, 0, 0), area('Darkwood Forest', 31, 300, 0)];
    expect(names(near, 10)).toHaveLength(1);
    const far = [area('Darkwood Forest', 977, 0, 0), area('Darkwood Forest', 31, 600, 0)];
    expect(names(far, 10)).toHaveLength(2);
  });

  it('places the same areas alike whatever order they arrive in', () => {
    const areas = [
      area('Bank Vault', 6, 100, 100),
      area('Trainers', 6, 100, 100),
      area('Twisting Alley', 6, 100, 100)
    ];
    expect(names(areas, 40)).toEqual(names([...areas].reverse(), 40));
  });

  it('writes nothing at a zoom that is not a size', () => {
    expect(names([area('Slums', 50, 0, 0)], 0)).toEqual([]);
    expect(names([area('Slums', 50, 0, 0)], Number.NaN)).toEqual([]);
  });
});
