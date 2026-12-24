import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CardChrome } from '../BentoCard';
import NavigationCard from '../NavigationCard';
import { CardSizeContext } from '../../hooks/useCardSize';
import { mount } from '../../hooks/__tests__/mount';
import type { ArrivalEstimate, ArrivalStretch } from '@shared/arrival';
import { EMPTY_CHARACTER } from '@shared/character';
import { NO_LOOP } from '@shared/loops';
import { IDLE_WALK, type WalkProgress } from '@shared/walk';

/*
 * The user, 2026-12-22, mockup B: the route card counts down to the
 * destination and lays the time out as stretches of road; the steps left
 * come back only when there is no estimate.
 */

const probe = mount();
afterEach(() => {
  probe.unmount();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.stubGlobal('window', {
    setInterval: () => 0,
    clearInterval: () => undefined,
    localStorage: { getItem: () => null, setItem: () => undefined }
  });
});

const stretch = (over: Partial<ArrivalStretch>): ArrivalStretch => ({
  kind: 'run',
  name: 'Darkwood Forest',
  room: '1/2',
  steps: 18,
  lairs: 0,
  monsters: [],
  rounds: 0,
  unweighed: 0,
  seconds: 52,
  health: null,
  ...over
});

const ESTIMATE: ArrivalEstimate = {
  madeAt: Date.now(),
  seconds: 400,
  low: 350,
  high: 490,
  underWay: null,
  stretches: [
    stretch({}),
    stretch({
      kind: 'fight',
      room: '1/20',
      steps: 9,
      lairs: 3,
      monsters: [{ name: 'orc rogue', count: 5 }],
      rounds: 21,
      seconds: 104
    }),
    stretch({ kind: 'rest', room: '1/29', steps: 0, seconds: 50, health: { from: 0.48, to: 0.8 } })
  ]
};

const walking: WalkProgress = {
  ...IDLE_WALK,
  status: 'walking',
  done: 10,
  total: 151,
  destination: "Miner's Guild",
  destinationRoom: { map: 1, room: 90 },
  step: { command: 'se', name: 'Darkwood Forest, Main Road', note: null, to: { map: 1, room: 2 } },
  ahead: [{ command: 'se', name: 'Darkwood Forest, Main Road', room: { map: 1, room: 2 } }],
  arrivalAt: Date.now() + 999_000
};

const card = (walk: WalkProgress, onChoose: ((map: number, room: number) => void) | null) =>
  probe.render(
    createElement(
      CardSizeContext.Provider,
      { value: 'medium' },
      createElement(NavigationCard, {
        ...({} as CardChrome),
        walk,
        loop: NO_LOOP,
        character: EMPTY_CHARACTER,
        rounds: null,
        loops: null,
        onChoose,
        onStart: vi.fn(),
        onStop: vi.fn(),
        onWalkOn: vi.fn(),
        onPartyShort: vi.fn(),
        onReverseLoop: vi.fn()
      })
    )
  );

const byClass = (name: string) =>
  probe.root().findAll((node) => typeof node.type === 'string' && node.props.className === name);

describe('the route card’s time to the destination', () => {
  it('draws the road by stretch while the estimate stands, the steps list gone', () => {
    const chosen: Array<[number, number]> = [];
    card({ ...walking, estimate: ESTIMATE }, (map, room) => chosen.push([map, room]));
    const rows = probe
      .root()
      .findAll((node) => node.type === 'li' && node.props['data-kind'] !== undefined);
    expect(rows.map((row) => row.props['data-kind'])).toEqual(['run', 'fight', 'rest']);
    expect(rows[0]!.props['data-now']).toBe('');
    expect(byClass('arrival-segment')).toHaveLength(3);
    expect(byClass('progression nav-steps')).toHaveLength(0);
    // The countdown is the estimate's, not the walker's average.
    expect(byClass('arrival-left')[0]!.children[0]).toMatch(/^6m (39|40)s$/);
    // A stretch's room opens in the route panel.
    rows[1]!.findByType('button').props.onClick();
    expect(chosen).toEqual([[1, 20]]);
  });

  it('lists the steps and counts down from the walk’s average with no estimate', () => {
    card(walking, null);
    expect(byClass('arrival-segment')).toHaveLength(0);
    expect(byClass('progression nav-steps')).toHaveLength(1);
    expect(byClass('arrival-left')[0]!.children[0]).toMatch(/^16m \d\ds$/);
  });

  it('draws no countdown from the average while the walk holds', () => {
    card({ ...walking, hold: 'fight' }, null);
    expect(byClass('arrival-left')).toHaveLength(0);
  });
});
