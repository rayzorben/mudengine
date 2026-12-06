import { describe, expect, it } from 'vitest';

import { awayCorners, cornersFor, directionTo, placeOf } from '../compass';
import type { MapAway } from '@shared/map';

const way = (kind: MapAway['kind']): MapAway => ({ kind, to: '2/1', name: 'There', command: kind });

describe('the exit compass, worked out', () => {
  it('names the way from one room to its neighbour on the grid', () => {
    expect(directionTo({ x: 0, y: 0 }, { x: 10, y: -10 })).toBe('ne');
    expect(directionTo({ x: 0, y: 0 }, { x: -10, y: 0 })).toBe('w');
    expect(directionTo({ x: 0, y: 0 }, { x: 0, y: 0 })).toBeNull();
  });

  it('puts up on a top corner and down on a bottom one, skipping corners with an exit', () => {
    const placed = cornersFor(['ne', 'se'], [way('up'), way('down')], awayCorners);
    expect(placed.map((entry) => entry.corner)).toEqual(['nw', 'sw']);
  });

  it('shares a corner only when every corner is an exit', () => {
    const placed = cornersFor(['ne', 'nw', 'se', 'sw'], [way('down')], awayCorners);
    expect(placed.map((entry) => entry.corner)).toEqual(['se']);
  });

  it('badges what kind of place a room is, and nothing for a plain room', () => {
    expect(placeOf({ kind: 'shop', place: 'inn' })).toBe('inn');
    expect(placeOf({ kind: 'shop' })).toBe('shop');
    expect(placeOf({ kind: 'lair' })).toBe('lair');
    expect(placeOf({ kind: 'room' })).toBeNull();
  });
});
