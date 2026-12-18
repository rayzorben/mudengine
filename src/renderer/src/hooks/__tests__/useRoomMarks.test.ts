import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import type { Corpses } from '@shared/corpses';
import type { Find } from '@shared/finds';
import type { RoomMarks } from '../../lib/mapView';
import { useRoomMarks } from '../useRoomMarks';
import { mount } from './mount';

/*
 * Every map draws the marks this builds (the user, 2026-12-01). A push is
 * parsed afresh, so equal corpses arrive as a new array and must not make a
 * new bundle, or every map redraws on every status line.
 */

const probe = mount();
afterEach(() => probe.unmount());

const seen: RoomMarks[] = [];
function Probe({ finds, corpses }: { finds: readonly Find[]; corpses: Corpses }) {
  seen.push(useRoomMarks(finds, corpses));
  return null;
}

const corpse = {
  map: 8,
  room: 915,
  name: 'Stable',
  at: 1,
  gear: null,
  wokeIn: null,
  movedAt: null
};
const NO_FINDS: readonly Find[] = [];

describe('useRoomMarks', () => {
  it('names the corpses rooms, and holds still between equal pushes', () => {
    seen.length = 0;
    probe.render(createElement(Probe, { finds: NO_FINDS, corpses: [corpse] }));
    probe.render(createElement(Probe, { finds: NO_FINDS, corpses: [{ ...corpse }] }));
    expect(seen[0]).toEqual({ finds: [], corpses: ['8/915'] });
    expect(seen[1]).toBe(seen[0]);
  });

  it('makes a new bundle when a corpse goes', () => {
    seen.length = 0;
    probe.render(createElement(Probe, { finds: NO_FINDS, corpses: [corpse] }));
    probe.render(createElement(Probe, { finds: NO_FINDS, corpses: [] }));
    expect(seen[1]).not.toBe(seen[0]);
    expect(seen[1]!.corpses).toEqual([]);
  });
});
