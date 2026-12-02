import { describe, expect, it } from 'vitest';

import {
  FETCH_ALL,
  fetchedItems,
  fetchOn,
  fetchPick,
  fetchPicked,
  fetchStops,
  fetchSwitched
} from '../routeFetch';
import type { Route, RouteHazard, RouteStep } from '@shared/world';

const step = (index: number): RouteStep => ({
  from: `1/${index}`,
  to: `1/${index + 1}`,
  direction: 'e',
  command: 'e',
  name: `Room ${index}`,
  requirement: null,
  dark: false
});
const RAFT = { id: 690, name: 'log raft' };
const SKIFF = { id: 691, name: 'wooden skiff' };
const KEY = { id: 1, name: 'bone key' };
const COUNTER = { shop: 'Boat Launch', roomName: 'Silvermere Docks', moves: 12 };
const river = (needs: RouteHazard['needs']): RouteHazard => ({
  id: 753,
  spell: 'silver river',
  rooms: 3,
  share: 0.12,
  unread: false,
  summons: false,
  relocates: false,
  needs,
  needsSpell: []
});
const way = (over: Partial<Route> = {}): Route => ({
  steps: [1, 2, 3, 4, 5].map(step),
  cost: 5,
  blocked: false,
  ...over
});

describe('the fetches of a way, as steps of it', () => {
  /* The Silver River refused without a raft: the plan buys one, two would do. */
  const keyed = way({
    needs: [RAFT],
    fetches: [{ item: RAFT, how: 'buy', roomName: 'Silvermere Docks', after: 2 }],
    hazards: [river([SKIFF, { ...RAFT, counter: COUNTER }])]
  });

  it('is the stopper the plan buys, in its place, with every item that would do', () => {
    const [stop, ...rest] = fetchStops(keyed);
    expect(rest).toEqual([]);
    expect(stop).toMatchObject({
      item: { ...RAFT, counter: COUNTER },
      spell: 'silver river',
      after: 2,
      required: true
    });
    expect(stop!.choices.map((choice) => choice.id)).toEqual([SKIFF.id, RAFT.id]);
    expect(stop!.planned?.how).toBe('buy');
  });

  it('fetches every stop until one is turned off, and never turns off one the way needs', () => {
    const optional = way({ hazards: [river([RAFT, SKIFF])] });
    const [stop] = fetchStops(optional);
    expect(stop).toMatchObject({ item: RAFT, planned: null, after: 0, required: false });
    expect(fetchedItems([stop!], FETCH_ALL)).toEqual([RAFT]);
    const off = fetchSwitched(FETCH_ALL, stop!, false);
    expect(fetchOn(stop!, off)).toBe(false);
    expect(fetchedItems([stop!], off)).toEqual([]);
    expect(fetchedItems([stop!], fetchSwitched(off, stop!, true))).toEqual([RAFT]);
    const [needed] = fetchStops(keyed);
    expect(fetchOn(needed!, fetchSwitched(FETCH_ALL, needed!, false))).toBe(true);
  });

  it('fetches the item picked instead, and the planned one for a pick that would not do', () => {
    const [stop] = fetchStops(keyed);
    const picked = fetchPicked(FETCH_ALL, stop!, SKIFF.id);
    expect(fetchPick(stop!, picked)).toEqual(SKIFF);
    expect(fetchedItems([stop!], picked)).toEqual([SKIFF]);
    expect(fetchedItems([stop!], fetchPicked(FETCH_ALL, stop!, 999))).toEqual([RAFT]);
  });

  it('puts the fetches in the order the way reaches them, a key with no choice', () => {
    const both = way({
      needs: [KEY, RAFT],
      fetches: [
        { item: KEY, how: 'kill', roomName: 'Cave', monster: 'dark monk', after: 4 },
        { item: RAFT, how: 'buy', roomName: 'Silvermere Docks', after: 1 }
      ],
      hazards: [river([RAFT])],
      steps: [1, 2, 3, 4, 5].map((index) =>
        index === 5
          ? ({
              ...step(index),
              requirement: { kind: 'key', raw: `Key: ${KEY.id}`, keyId: KEY.id }
            } as RouteStep)
          : step(index)
      )
    });
    const stops = fetchStops(both);
    expect(stops.map((stop) => [stop.item.id, stop.after])).toEqual([
      [RAFT.id, 1],
      [KEY.id, 4]
    ]);
    expect(stops[1]).toMatchObject({ spell: null, choices: [KEY] });
  });

  it('is nothing for a way that wants nothing', () => {
    expect(fetchStops(way())).toEqual([]);
  });
});
