import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { layoutMap, NO_EXTENT, type LocalMap } from '@shared/map';
import MapPlan from '../MapPlan';
import { mount } from '../../hooks/__tests__/mount';
import type { MapDetail } from '../../lib/mapView';

/*
 * The user, 2026-11-30: the room the character died in wears a gravestone
 * with a pulsing beacon on the map until the corpse is recovered.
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
    vertical: null,
    shop: false,
    lair: false
  }))
};

const draw = (corpse: string | null, perRoom = 30, detail: MapDetail = 'full'): void =>
  probe.render(
    createElement(MapPlan, {
      map,
      corpse,
      detail,
      onLook: () => undefined,
      viewport: { view: { perRoom, pan: { x: 0, y: 0 } }, box: { width: 300, height: 200 } }
    })
  );

const marks = () => probe.root().findAll((node) => node.props.className === 'map-corpse');

describe('the corpse on the map', () => {
  it('stands over the room the corpse lies in, and nowhere without one', () => {
    draw('1/3');
    const at = layoutMap(map).nodes.find((node) => node.id === '1/3')!;
    expect(marks()).toHaveLength(1);
    expect(marks()[0]!.props.transform).toBe(`translate(${at.x} ${at.y}) scale(1)`);
    draw(null);
    expect(marks()).toHaveLength(0);
  });

  it('is drawn at plain zoom, larger as the map zooms out', () => {
    draw('1/3', 5, 'plain');
    expect(marks()).toHaveLength(1);
    expect(marks()[0]!.props.transform).toMatch(/scale\(5\)$/);
  });

  it('is not drawn for a room the map has not placed', () => {
    draw('1/3');
    expect(marks()).toHaveLength(1);
    draw('9/9');
    expect(marks()).toHaveLength(0);
  });
});
