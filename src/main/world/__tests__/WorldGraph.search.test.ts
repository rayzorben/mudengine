/**
 * WorldGraph: what a search costs. The rooms a search prices, and what one
 * ask keeps of a traveller's own answers. Helpers: `WorldGraph.harness.ts`.
 */
import { describe, expect, it } from 'vitest';

import type { Traveller } from '../WorldGraph';
import { roomId, type WorldRoom } from '../../../shared/world';
import { makeWorld } from './WorldGraph.harness';

/** A street of `count` rooms on map 1, walked both ways: Room 1 at the west end. */
const street = (count: number): Array<Record<string, unknown>> =>
  Array.from({ length: count }, (_, i) => ({
    m: 1,
    r: i + 1,
    n: `Room ${i + 1}`,
    x: {
      ...(i + 1 < count ? { e: { m: 1, r: i + 2 } } : {}),
      ...(i > 0 ? { w: { m: 1, r: i } } : {})
    }
  }));

/**
 * A traveller whose `sought` says no and records each room it is asked
 * about: the one function only a step's price asks, once a way priced.
 */
function watched(): { traveller: Traveller; asked: string[] } {
  const asked: string[] = [];
  const sought = (room: WorldRoom): boolean => {
    asked.push(room.name);
    return false;
  };
  return { traveller: { sought }, asked };
}

describe('a search walks toward where it is going', () => {
  it('prices the rooms on the way and none behind the start', () => {
    const { traveller, asked } = watched();
    const route = makeWorld(street(60)).route(roomId(1, 30), roomId(1, 35), traveller);
    expect(route.steps.map((step) => step.name)).toEqual([
      'Room 31',
      'Room 32',
      'Room 33',
      'Room 34',
      'Room 35'
    ]);
    // Room 29 is the one step west the start prices; Room 30 is the step back from Room 31.
    expect([...new Set(asked)].sort()).toEqual([
      'Room 29',
      'Room 30',
      'Room 31',
      'Room 32',
      'Room 33',
      'Room 34',
      'Room 35'
    ]);
  });

  it('still takes the cheaper way where the way with fewer moves is dearer', () => {
    // Gate → Lair → Keep is two moves; Gate → Long Way → Longer Way → Keep is three.
    const world = makeWorld([
      { m: 1, r: 1, n: 'Gate', x: { n: { m: 1, r: 2 }, e: { m: 1, r: 3 } } },
      { m: 1, r: 2, n: 'Lair', lair: '(Max 1): 7,', x: { s: { m: 1, r: 1 }, n: { m: 1, r: 4 } } },
      { m: 1, r: 3, n: 'Long Way', x: { w: { m: 1, r: 1 }, n: { m: 1, r: 5 } } },
      { m: 1, r: 5, n: 'Longer Way', x: { s: { m: 1, r: 3 }, w: { m: 1, r: 4 } } },
      { m: 1, r: 4, n: 'Keep', x: { s: { m: 1, r: 2 }, e: { m: 1, r: 5 } } }
    ]);
    const round = world.route(roomId(1, 1), roomId(1, 4), {
      danger: (room) => (room.name === 'Lair' ? 0.5 : null)
    });
    expect(round.steps.map((step) => step.name)).toEqual(['Long Way', 'Longer Way', 'Keep']);
    expect(round.cost).toBe(3);
  });
});

describe('two ways of one cost', () => {
  /*
   * Gate → West → West End → Keep and Gate → East → East End → Keep, three
   * steps each. With `cut`, a short cut East → Keep the traveller was refused
   * at: one move from East to the Keep, and dearer than any walk.
   */
  const rooms = (gateFirst: 'w' | 'e', cut: boolean): Array<Record<string, unknown>> => {
    const west = { w: { m: 1, r: 2 } };
    const east = { e: { m: 1, r: 3 } };
    return [
      { m: 1, r: 1, n: 'Gate', x: gateFirst === 'w' ? { ...west, ...east } : { ...east, ...west } },
      { m: 1, r: 2, n: 'West', x: { n: { m: 1, r: 4 } } },
      { m: 1, r: 3, n: 'East', x: { n: { m: 1, r: 5 }, ...(cut ? { u: { m: 1, r: 6 } } : {}) } },
      { m: 1, r: 4, n: 'West End', x: { e: { m: 1, r: 6 } } },
      { m: 1, r: 5, n: 'East End', x: { w: { m: 1, r: 6 } } },
      { m: 1, r: 6, n: 'Keep', x: {} }
    ];
  };
  const refused: Traveller = { refused: new Set(['1/3|u']) };
  const names = (gateFirst: 'w' | 'e', cut?: Traveller): string[] =>
    makeWorld(rooms(gateFirst, cut !== undefined))
      .route(roomId(1, 1), roomId(1, 6), cut ?? {})
      .steps.map((step) => step.name);

  it('takes the way from the lower-numbered of two rooms as cheap, whichever exit is listed first', () => {
    expect(names('w')).toEqual(['West', 'West End', 'Keep']);
    expect(names('e')).toEqual(['West', 'West End', 'Keep']);
  });

  it('takes the same way when the other is fewer moves from the goal and no cheaper', () => {
    // East is one move from the Keep by the refused exit, so the search walks East first.
    expect(names('w', refused)).toEqual(['West', 'West End', 'Keep']);
    expect(names('e', refused)).toEqual(['West', 'West End', 'Keep']);
  });
});

describe('one ask of the realm', () => {
  it("asks a traveller's function about a room once, however many searches it runs", () => {
    const world = makeWorld(street(12));
    const { traveller, asked } = watched();
    world.asking(() => {
      world.route(roomId(1, 2), roomId(1, 9), traveller);
      // Spread from the first, as the router spreads a traveller for each alternative.
      world.route(roomId(1, 2), roomId(1, 9), { ...traveller, keys: [1] });
    });
    expect(asked.length).toBeGreaterThan(0);
    expect(asked).toHaveLength(new Set(asked).size);
  });

  it('keeps nothing once the ask has returned', () => {
    const world = makeWorld(street(12));
    const { traveller, asked } = watched();
    world.asking(() => world.route(roomId(1, 2), roomId(1, 9), traveller));
    const once = asked.length;
    world.asking(() => world.route(roomId(1, 2), roomId(1, 9), traveller));
    expect(asked).toHaveLength(once * 2);
  });

  it('shares its answers with an ask made inside it, and refuses work that is not finished', () => {
    const world = makeWorld(street(12));
    const { traveller, asked } = watched();
    world.asking(() => {
      world.asking(() => world.route(roomId(1, 2), roomId(1, 9), traveller));
      world.route(roomId(1, 2), roomId(1, 9), traveller);
    });
    expect(asked).toHaveLength(new Set(asked).size);
    expect(() => world.asking(() => Promise.resolve(1))).toThrow(/asynchronous/);
    expect(() =>
      world.asking(() => {
        throw new Error('mid-plan');
      })
    ).toThrow('mid-plan');
    // And neither left an ask open behind it: two routes outside one ask twice.
    const before = asked.length;
    world.route(roomId(1, 2), roomId(1, 9), traveller);
    world.route(roomId(1, 2), roomId(1, 9), traveller);
    expect(asked.length).toBeGreaterThan(before + 1);
  });
});
