import { describe, expect, it, vi } from 'vitest';

import { Navigation, type NavigationParts } from '../navigation';
import { worldOf } from '../../world/__tests__/realmFile';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { roomId, type RoomId } from '../../../shared/world';

/*
 * Issue 29: a press on the way around the vortex buys a key for a shorter way
 * where there is one, and that way went by the vortex.
 */
describe('the way through a door whose key is bought', () => {
  /** A locksmith's square; a vortex to a locked door before the goal, and a long road round. */
  const world = worldOf(
    [
      {
        m: 1,
        r: 1,
        n: 'Locksmith Row',
        x: { e: { m: 4, r: 1 } },
        s: 1,
        cmd: [{ say: ['go vortex'], to: '9/1' }]
      },
      { m: 9, r: 1, n: 'Gatehouse', x: { e: { m: 7, r: 1, i: 'Key: 1124' } } },
      ...Array.from({ length: 80 }, (_, i) => ({
        m: 4,
        r: i + 1,
        n: 'Long Road',
        x: { e: i === 79 ? { m: 7, r: 1 } : { m: 4, r: i + 2 } }
      })),
      { m: 7, r: 1, n: 'Hazy Swamp', x: {} }
    ],
    {
      v: 97,
      items: [{ id: 1124, n: 'angular key', price: 1 }],
      shops: [{ id: 1, n: 'Locksmith', items: [1124], markup: 0 }]
    }
  );
  const navigation = new Navigation({
    world: () => world,
    tracker: {
      current: { ...EMPTY_CHARACTER, room: { ...EMPTY_CHARACTER.room, map: 1, number: 1 } }
    },
    errands: {
      travellerNow: () => ({ keys: [], packKnown: true, wealth: 1_000_000, purse: 1_000_000 }),
      reachKey: () => 'level 45',
      priceAt: () => 1
    },
    odds: () => ({ mob: () => ({ kind: 'unread' }), lair: () => ({ kind: 'unread' }) })
  });

  it('is not one by the vortex the way pressed goes around', () => {
    const road = navigation.leg('1/1', '7/1', { keys: [], packKnown: true })!;
    expect(road.steps).toHaveLength(81);
    // Positive control: any other press is offered the key and the vortex.
    const bought = navigation.boughtTo(road);
    expect(bought?.way.steps.map((step) => step.command)).toContain('go vortex');
    expect(navigation.boughtTo({ ...road, portalsShut: { kind: 'vortex' } })).toBeNull();
  });
});

/*
 * The engine's sweep of what is within reach, kept for the character as it
 * stands (`withinNow`): the hunting survey asks the same sweeps on every ask.
 */
describe('the rooms within reach, kept', () => {
  function engine(): {
    navigation: Navigation;
    sweeps: ReturnType<typeof vi.fn>;
    reach: { key: string };
  } {
    const reach = { key: 'level 3' };
    const sweeps = vi.fn((from: RoomId, steps: number) => new Map<RoomId, number>([[from, steps]]));
    const world = { withinSteps: sweeps } as unknown as ReturnType<NavigationParts['world']>;
    const navigation = new Navigation({
      world: () => world,
      tracker: { current: EMPTY_CHARACTER },
      errands: {
        travellerNow: () => ({}),
        reachKey: () => reach.key,
        priceAt: () => null
      },
      odds: () => ({ mob: () => ({ kind: 'unread' }), lair: () => ({ kind: 'unread' }) })
    });
    return { navigation, sweeps, reach };
  }
  const state: CharacterState = EMPTY_CHARACTER;

  it('sweeps once for the same room, steps and reach', () => {
    const { navigation, sweeps } = engine();
    const first = navigation.withinNow(roomId(1, 1), 5, state);
    expect(navigation.withinNow(roomId(1, 1), 5, state)).toBe(first);
    expect(sweeps).toHaveBeenCalledTimes(1);
    navigation.withinNow(roomId(1, 1), 6, state);
    navigation.withinNow(roomId(1, 2), 5, state);
    expect(sweeps).toHaveBeenCalledTimes(3);
  });

  it('keeps one whole-realm sweep, the last room asked from, beside every ring', () => {
    const { navigation, sweeps } = engine();
    const ring = navigation.withinNow(roomId(1, 1), 5, state);
    navigation.withinNow(roomId(1, 1), Number.POSITIVE_INFINITY, state);
    const latest = navigation.withinNow(roomId(1, 2), Number.POSITIVE_INFINITY, state);
    expect(navigation.withinNow(roomId(1, 2), Number.POSITIVE_INFINITY, state)).toBe(latest);
    expect(navigation.withinNow(roomId(1, 1), 5, state)).toBe(ring);
    expect(sweeps).toHaveBeenCalledTimes(3);
    // A room walked away from is swept again: each whole-realm sweep holds every room.
    navigation.withinNow(roomId(1, 1), Number.POSITIVE_INFINITY, state);
    expect(sweeps).toHaveBeenCalledTimes(4);
  });

  it('sweeps again once what decides a way has moved', () => {
    const { navigation, sweeps, reach } = engine();
    navigation.withinNow(roomId(1, 1), 5, state);
    reach.key = 'level 4';
    navigation.withinNow(roomId(1, 1), 5, state);
    expect(sweeps).toHaveBeenCalledTimes(2);
  });
});
