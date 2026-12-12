import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NO_EXTENT, type LocalMap, type MapCell } from '@shared/map';
import MapPlan from '../MapPlan';
import { mount } from '../../hooks/__tests__/mount';
import type { MapDetail } from '../../lib/mapView';
import type { MapStyle } from '@shared/config';
import { flatCells } from '@shared/__tests__/flatCells';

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

const cell = (
  id: string,
  gx: number,
  gy: number,
  extra: Partial<MapCell> = {}
): Omit<MapCell, 'to'> => ({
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
  cells: flatCells([
    cell('1/1', 0, 0, {
      exits: ['e', 'ne', 'w', 'u'],
      blocked: { e: { kind: 'door', label: 'door', detail: 'A door: open door', raw: '' } },
      away: [{ kind: 'up', to: '2/1', name: 'Loft', command: 'u' }]
    }),
    cell('1/2', 1, 0, { exits: ['w'], shop: true, place: 'temple' }),
    cell('1/3', 1, -1, { exits: ['sw'], lair: true, lairOdds: 'risky' })
  ])
};

const draw = (style: MapStyle, detail: MapDetail = 'full'): void =>
  probe.render(
    createElement(MapPlan, {
      map,
      rooms: { finds: [], corpses: [] },
      detail,
      onLook: () => undefined,
      style,
      walker: null,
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

/*
 * The user, 2026-12-06: bosses and their respawn clock, the character's name,
 * heading and footsteps, an arrow on the edge, and areas named zoomed out.
 */
describe('the compass marking bosses and the character', () => {
  const minute = 60_000;
  const now = Date.now();
  const street = (id: string, gx: number, extra: Partial<MapCell> = {}) =>
    cell(id, gx, 0, { name: 'Bandit Road', exits: ['e', 'w'], ...extra });
  const road: LocalMap = {
    centre: '1/1',
    dropped: 0,
    placed: 6,
    extent: NO_EXTENT,
    cells: flatCells([
      street('1/0', -1),
      street('1/1', 0),
      street('1/2', 1, {
        boss: { name: 'Bandit Chief', regenHours: 1 },
        bossKilled: now - 10 * minute
      }),
      street('1/3', 2, {
        boss: { name: 'Hill Giant', regenHours: 1 },
        bossKilled: now - 120 * minute
      }),
      street('1/4', 3, { boss: { name: 'Bone Lich', regenHours: 2 } }),
      street('1/5', 4)
    ])
  };
  const home = vi.fn();
  const walker = { name: 'Rayzor', steps: ['1/0'], home };
  const drawRoad = (detail: MapDetail = 'full', pan = { x: 0, y: 0 }, perRoom = 30): void =>
    probe.render(
      createElement(MapPlan, {
        map: road,
        rooms: { finds: [], corpses: [] },
        detail,
        onLook: () => undefined,
        style: 'compass',
        walker,
        viewport: { view: { perRoom, pan }, box: { width: 300, height: 200 } }
      })
    );
  const tiles = (): string[] => all('map-room').map((room) => room.props['data-room'] as string);

  it('draws each boss as down with its clock, should be up, or not killed', () => {
    drawRoad();
    expect(all('map-boss').map((boss) => boss.props['data-state'])).toEqual([
      'killed',
      'due',
      'unknown'
    ]);
    expect(all('map-boss-clock')).toHaveLength(1);
  });

  it('flags the character by name, faces it the way it came, and leaves its footsteps', () => {
    drawRoad();
    const flag = all('map-flag')[0]!.findAll((node) => node.type === 'text');
    expect(flag.map((text) => text.props.children)).toEqual(['Rayzor']);
    expect(all('map-heading')).toHaveLength(1);
    expect(all('map-steps')[0]!.findAll((node) => node.type === 'circle')).toHaveLength(1);
  });

  it('points at the character from the edge once it is out of the window, and goes back on a press', () => {
    drawRoad();
    expect(all('map-edge')).toHaveLength(0);
    drawRoad('full', { x: 200, y: 0 });
    const edge = all('map-edge')[0]!;
    expect(edge.props['data-direction']).toBe('known');
    edge.props.onClick();
    expect(home).toHaveBeenCalledTimes(1);
  });

  it('draws each area as a ribbon with a glow zoomed out and writes its name, bosses still marked', () => {
    drawRoad('plain');
    expect(all('map-glow-path')).toHaveLength(1);
    expect(all('map-ribbon')).toHaveLength(1);
    // Every corridor of the road is in the ribbon, and none is drawn as a line of its own.
    expect((all('map-ribbon')[0]!.props.d as string).match(/M/g)).toHaveLength(5);
    expect(all('map-links')[0]!.findAll((node) => node.type === 'line')).toHaveLength(0);
    const names = all('map-area-names')[0]!.findAll((node) => node.type === 'text');
    expect(names.map((name) => name.props.children)).toEqual(['Bandit Road']);
    expect(all('map-boss')).toHaveLength(3);
    // A tile for every room once each is as large as at the slider's dense end.
    expect(tiles()).toHaveLength(6);
  });

  /* The user, 2026-12-06, the "landmarks first" mockup. */
  it('draws no room tile furthest out but the one stood in, and brings the bosses in first', () => {
    drawRoad('plain', { x: 0, y: 0 }, 4);
    expect(tiles()).toEqual(['1/1']);
    expect(all('map-ribbon')).toHaveLength(1);
    expect(all('map-boss')).toHaveLength(3);
    // The road is six rooms and its name is longer than they are at this zoom.
    expect(all('map-area-names')[0]!.findAll((node) => node.type === 'text')).toHaveLength(0);

    drawRoad('plain', { x: 0, y: 0 }, 6);
    // The road's other two rooms each sit between two others and come in later.
    expect(tiles()).toEqual(['1/1', '1/2', '1/3', '1/4']);
  });

  it('keeps a tile on every room of the way at any zoom', () => {
    probe.render(
      createElement(MapPlan, {
        map: road,
        rooms: { finds: [], corpses: [] },
        detail: 'plain',
        onLook: () => undefined,
        path: ['1/1', '1/0'],
        stops: ['1/5'],
        style: 'compass',
        walker,
        viewport: { view: { perRoom: 4, pan: { x: 0, y: 0 } }, box: { width: 300, height: 200 } }
      })
    );
    expect(tiles()).toEqual(['1/0', '1/1', '1/5']);
  });

  it('keeps every tile on a map whose click picks a room, so any room can be picked', () => {
    probe.render(
      createElement(MapPlan, {
        map: road,
        rooms: { finds: [], corpses: [] },
        detail: 'plain',
        onChoose: () => undefined,
        onLook: () => undefined,
        style: 'compass',
        walker: null,
        viewport: { view: { perRoom: 4, pan: { x: 0, y: 0 } }, box: { width: 300, height: 200 } }
      })
    );
    expect(tiles()).toHaveLength(6);
  });
});
