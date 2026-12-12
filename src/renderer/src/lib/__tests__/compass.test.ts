import { describe, expect, it } from 'vitest';

import { awayCorners, blockedWays, cornersFor, directionTo, placeOf } from '../compass';
import { layoutMap, NO_EXTENT, type LocalMap, type MapAway } from '@shared/map';

const way = (kind: MapAway['kind']): MapAway => ({ kind, to: '2/1', name: 'There', command: kind });

describe('the exit compass, worked out', () => {
  it('names the way from one room to its neighbour on the grid', () => {
    expect(directionTo({ x: 0, y: 0 }, { x: 10, y: -10 })).toBe('ne');
    expect(directionTo({ x: 0, y: 0 }, { x: -10, y: 0 })).toBe('w');
    expect(directionTo({ x: 0, y: 0 }, { x: 0, y: 0 })).toBeNull();
  });

  it('colours a door’s way out by the exit at each end, however the corridor is drawn', () => {
    const door = { kind: 'door' as const, label: 'door', detail: 'A door', raw: '' };
    // A bent corridor: 1/1's way south leads to 1/3, a square south-east, whose way north leads back.
    const map: LocalMap = {
      centre: '1/1',
      dropped: 0,
      placed: 2,
      extent: NO_EXTENT,
      cells: [
        {
          id: '1/1',
          name: 'A',
          gx: 0,
          gy: 0,
          exits: ['s'],
          to: { s: '1/3' },
          blocked: { s: door },
          vertical: null,
          shop: false,
          lair: false
        },
        {
          id: '1/3',
          name: 'B',
          gx: 1,
          gy: 1,
          exits: ['n'],
          to: { n: '1/1' },
          vertical: null,
          shop: false,
          lair: false
        }
      ]
    };
    const ways = blockedWays(layoutMap(map));
    expect([...(ways.get('1/1') ?? [])]).toEqual([['s', 'door']]);
    expect([...(ways.get('1/3') ?? [])]).toEqual([['n', 'door']]);
    // A passage with no way back colours only the end it leaves.
    map.cells[1]!.to = {};
    expect(blockedWays(layoutMap(map)).has('1/3')).toBe(false);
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
