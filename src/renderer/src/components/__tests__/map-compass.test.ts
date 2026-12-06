import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NO_EXTENT, type LocalMap, type MapCell } from '@shared/map';
import MapPlan from '../MapPlan';
import { mount } from '../../hooks/__tests__/mount';
import type { MapDetail } from '../../lib/mapView';
import type { MapStyle } from '@shared/config';

/*
 * The user, 2026-12-06, choosing the C3 mockup: every map draws each room as a
 * tile with a ray for each way out, what stands in a corridor as a chip on it,
 * and a room's place and its ways off the plane in a corner with no exit.
 */

const probe = mount();
beforeEach(() => vi.stubGlobal('window', { clearTimeout, setTimeout }));
afterEach(() => {
  probe.unmount();
  vi.unstubAllGlobals();
});

const cell = (id: string, gx: number, gy: number, extra: Partial<MapCell> = {}): MapCell => ({
  id,
  name: id,
  gx,
  gy,
  exits: [],
  vertical: null,
  shop: false,
  lair: false,
  ...extra
});

/* A room with ways east and north-east and a door east; a shop to the east; a lair north-east. */
const map: LocalMap = {
  centre: '1/1',
  dropped: 0,
  placed: 3,
  extent: NO_EXTENT,
  cells: [
    cell('1/1', 0, 0, {
      exits: ['e', 'ne', 'w', 'u'],
      blocked: { e: { kind: 'door', label: 'door', detail: 'A door: open door', raw: '' } },
      away: [{ kind: 'up', to: '2/1', name: 'Loft', command: 'u' }]
    }),
    cell('1/2', 1, 0, { exits: ['w'], shop: true, place: 'temple' }),
    cell('1/3', 1, -1, { exits: ['sw'], lair: true, lairOdds: 'risky' })
  ]
};

const draw = (style: MapStyle, detail: MapDetail = 'full'): void =>
  probe.render(
    createElement(MapPlan, {
      map,
      rooms: { finds: [], corpses: [] },
      detail,
      onLook: () => undefined,
      style,
      viewport: { view: { perRoom: 30, pan: { x: 0, y: 0 } }, box: { width: 300, height: 200 } }
    })
  );

const all = (className: string) =>
  probe.root().findAll((node) => node.props.className === className);
const inRoom = (id: string, className: string) =>
  probe
    .root()
    .find((node) => node.props.className === 'map-room' && node.props['data-room'] === id)
    .findAll((node) => node.props.className === className);

describe('the exit compass', () => {
  it('draws a ray for every way out on the plane, the one west into an unplaced room too', () => {
    draw('compass');
    expect(inRoom('1/1', 'map-ray')).toHaveLength(3);
    // Five directions with no exit are dim points; up is not on the plane.
    expect(inRoom('1/1', 'map-ray-none')).toHaveLength(5);
  });

  it('colours the ray through a door at both ends, and puts a chip on the corridor', () => {
    draw('compass');
    const kinds = (id: string) =>
      inRoom(id, 'map-ray').map((ray) => ray.props['data-kind'] as string | undefined);
    expect(kinds('1/1').filter((kind) => kind === 'door')).toHaveLength(1);
    expect(kinds('1/2')).toEqual(['door']);
    expect(all('map-chip').map((chip) => chip.props['data-kind'])).toEqual(['door']);
  });

  it('sets the place and the way up in corners with no exit', () => {
    draw('compass');
    const up = probe.root().find((node) => node.props.className === 'map-away');
    expect(up.props['data-kind']).toBe('up');
    expect(up.props['data-room']).toBe('1/1');
    expect(all('map-badge').map((badge) => badge.props['data-place'])).toEqual(['temple', 'lair']);
    expect(all('map-badge').find((b) => b.props['data-place'] === 'lair')?.props['data-odds']).toBe(
      'risky'
    );
  });

  it('rings the room stood in and names each corridor out of it', () => {
    draw('compass');
    expect(inRoom('1/1', 'map-you')).toHaveLength(1);
    expect(inRoom('1/1', 'map-sonar')).toHaveLength(2);
    const names = all('map-exit-names')[0]!.findAll((node) => node.type === 'text');
    expect(names.map((name) => name.props.children).sort()).toEqual(['e', 'ne']);
  });

  it('leaves out the rays, chips and corners zoomed out, keeping the ring', () => {
    draw('compass', 'plain');
    expect(all('map-ray')).toHaveLength(0);
    expect(all('map-chip')).toHaveLength(0);
    expect(all('map-badge')).toHaveLength(0);
    expect(inRoom('1/1', 'map-you')).toHaveLength(1);
  });

  it('is not drawn by the classic map, which keeps its shapes', () => {
    draw('classic');
    expect(all('map-ray')).toHaveLength(0);
    expect(all('map-badge')).toHaveLength(0);
    expect(
      probe.root().find((node) => node.props.className === 'map-plan').props['data-style']
    ).toBe('classic');
  });
});
