import { describe, expect, it } from 'vitest';

import { lapAhead, wayAhead, type WayAheadParts } from '../raftDropFor';
import { EMPTY_CHARACTER } from '../../../shared/character';
import type { Loop } from '../../../shared/loops';
import { NOT_MOVING, type Movement } from '../../../shared/movement';
import type { RouteStep } from '../../../shared/world';

const LOOP: Loop = {
  name: 'crypt',
  stops: [{ room: 'Crypt 1/3' }, { room: 'Crypt 1/4' }, { room: 'Crypt 1/5' }]
};
const errands: WayAheadParts['errands'] = {
  stopRoom: ({ at }) => (at === null || at.room > 9 ? null : `${at.map}/${at.room}`)
};
const STEPS = [{ to: '1/7' }, { to: '1/8' }] as RouteStep[];
const ROUTE: Movement = { kind: 'route', moving: true, resumable: false, onTrack: true };

function parts(over: Partial<WayAheadParts> = {}): WayAheadParts {
  return {
    tracker: { current: EMPTY_CHARACTER },
    errands,
    walker: { walking: false, remaining: [] },
    loops: { place: null, lapRun: 0 },
    movement: () => NOT_MOVING,
    taken: () => false,
    ...over
  };
}

const lapping = (reached: boolean): WayAheadParts['loops'] => ({
  place: {
    loop: LOOP,
    index: 1,
    lapBegunAt: reached ? 1 : null
  } as WayAheadParts['loops']['place'],
  lapRun: 4
});

describe('a lap ahead', () => {
  it('goes round to its first stop, and a bounce back down its list', () => {
    expect(lapAhead(errands, LOOP, 0).lap?.()).toEqual({
      joins: '1/3',
      rooms: ['1/3', '1/4', '1/5', '1/3']
    });
    expect(lapAhead(errands, { ...LOOP, bounce: true }, 2).lap?.()).toEqual({
      joins: '1/5',
      rooms: ['1/3', '1/4', '1/5', '1/5', '1/4', '1/3']
    });
  });

  it('is unplaced with a stop the realm cannot place', () => {
    const loop = { ...LOOP, stops: [...LOOP.stops, { room: 'Crypt 1/99' }] };
    expect(lapAhead(errands, loop, 0).lap?.()).toBeNull();
  });
});

describe('what is ahead of the character', () => {
  it('is the steps left of a walk, and nothing standing still', () => {
    const walker = { walking: true, remaining: STEPS };
    expect(wayAhead(parts({ walker, movement: () => ROUTE }))).toMatchObject({
      key: 'walk:1/8',
      steps: STEPS,
      lap: null
    });
    expect(wayAhead(parts())).toMatchObject({ steps: [], lap: null });
  });

  it('is the running lap, from the stop it heads for', () => {
    const movement = (): Movement => ({ ...ROUTE, kind: 'loop' });
    const ahead = wayAhead(parts({ loops: lapping(true), movement }));
    expect(ahead).toMatchObject({ key: 'lap:4', onLap: true });
    expect(ahead?.lap?.()?.joins).toBe('1/4');
    expect(wayAhead(parts({ loops: lapping(false), movement }))?.onLap).toBe(false);
  });

  it('is the player’s walk, over a lap stopped for it', () => {
    const walker = { walking: true, remaining: STEPS };
    const ahead = wayAhead(parts({ walker, loops: lapping(true), movement: () => ROUTE }));
    expect(ahead?.lap).toBeNull();
  });

  it('is not said for a follower, a trip, or a route stopped part way', () => {
    const following = {
      ...EMPTY_CHARACTER,
      party: { ...EMPTY_CHARACTER.party, following: 'Rayzor' }
    };
    expect(wayAhead(parts({ tracker: { current: following } }))).toBeNull();
    expect(wayAhead(parts({ taken: () => true }))).toBeNull();
    const stopped = { ...ROUTE, moving: false, resumable: true };
    expect(wayAhead(parts({ movement: () => stopped }))).toBeNull();
  });
});
