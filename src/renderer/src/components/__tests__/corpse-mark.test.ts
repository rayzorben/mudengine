import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { layoutMap, NO_EXTENT, type LocalMap } from '@shared/map';
import MapPlan from '../MapPlan';
import { mount } from '../../hooks/__tests__/mount';
import type { MapDetail } from '../../lib/mapView';
import { MAP_STYLES, type MapStyle } from '@shared/config';

/*
 * The user, 2026-11-30: every room a corpse lies in wears a gravestone with
 * a pulsing beacon on the map.
 */

const probe = mount();
// The picture's dwell timer is cleared on the way out.
beforeEach(() => vi.stubGlobal('window', { clearTimeout }));
afterEach(() => {
  probe.unmount();
  vi.unstubAllGlobals();
});

const map: LocalMap = {
  centre: '1/1',
  dropped: 0,
  placed: 3,
  extent: NO_EXTENT,
  cells: [
    ['1/1', 0, 0],
    ['1/2', 1, 0],
    ['1/3', 2, 0]
  ].map(([id, gx, gy]) => ({
    id: id as string,
    name: id as string,
    gx: gx as number,
    gy: gy as number,
    exits: [],
    to: {},
    vertical: null,
    shop: false,
    lair: false
  }))
};

let style: MapStyle = 'classic';
const draw = (corpses: string[], perRoom = 30, detail: MapDetail = 'full'): void =>
  probe.render(
    createElement(MapPlan, {
      map,
      rooms: { finds: [], corpses },
      detail,
      onLook: () => undefined,
      style,
      walker: null,
      viewport: { view: { perRoom, pan: { x: 0, y: 0 } }, box: { width: 300, height: 200 } }
    })
  );

const marks = () => probe.root().findAll((node) => node.props.className === 'map-corpse');

describe.each(MAP_STYLES)('the corpse on the %s map', (drawn) => {
  beforeEach(() => {
    style = drawn;
  });

  it('stands over every room a corpse lies in, and nowhere without one', () => {
    draw(['1/3', '1/2']);
    const at = (id: string) => layoutMap(map).nodes.find((node) => node.id === id)!;
    expect(marks().map((mark) => mark.props.transform)).toEqual([
      `translate(${at('1/2').x} ${at('1/2').y}) scale(1)`,
      `translate(${at('1/3').x} ${at('1/3').y}) scale(1)`
    ]);
    draw([]);
    expect(marks()).toHaveLength(0);
  });

  it('is drawn at plain zoom, larger as the map zooms out', () => {
    draw(['1/3'], 5, 'plain');
    expect(marks()).toHaveLength(1);
    expect(marks()[0]!.props.transform).toMatch(/scale\(5\)$/);
  });

  it('is not drawn for a room the map has not placed', () => {
    draw(['1/3']);
    expect(marks()).toHaveLength(1);
    draw(['9/9']);
    expect(marks()).toHaveLength(0);
  });
});
