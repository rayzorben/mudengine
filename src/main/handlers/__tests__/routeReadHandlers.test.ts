import { describe, expect, it } from 'vitest';

import { Invoke } from '../../../shared/ipc';
import type { Route } from '../../../shared/world';
import type { Handler } from '../../host/Host';
import type { RouteOptions } from '../../world/WorldGraph';
import { handleRouteReads, type RouteReadHandlerDeps } from '../routeReadHandlers';

const way: Route = { steps: [], cost: 3, blocked: false };

/** The two handlers over one placed character at 1/224, and every leg asked of it. */
function wired(over: Partial<RouteReadHandlerDeps> = {}): {
  ask(channel: string, map: number, room: number): Promise<Route>;
  legs: Array<{ from: string; to: string; options: RouteOptions }>;
} {
  const handlers = new Map<string, Handler>();
  const legs: Array<{ from: string; to: string; options: RouteOptions }> = [];
  handleRouteReads({
    transport: { handle: (channel, handler) => void handlers.set(channel, handler) },
    hasRooms: () => true,
    placed: () =>
      Promise.resolve({
        character: { room: { map: 1, number: 224 } } as never,
        leg: (from, to, options) => {
          legs.push({ from, to, options });
          return way;
        }
      }),
    nameOf: () => null,
    ...over
  });
  return {
    ask: (channel, map, room) =>
      Promise.resolve(handlers.get(channel)!(null as never, 'soul', map, room)) as Promise<Route>,
    legs
  };
}

describe('the route panel reading the way to a room', () => {
  it('reads the ways it opens on first, from where the character stands', async () => {
    const { ask, legs } = wired();
    expect(await ask(Invoke.routeTo, 7, 157)).toBe(way);
    expect(legs).toEqual([
      { from: '1/224', to: '7/157', options: { alternatives: true, first: true } }
    ]);
  });

  it('reads every other way a turn later, after what was already waiting on main', async () => {
    const { ask, legs } = wired();
    const order: string[] = [];
    // Positive control: what was waiting on main when the ask came is served, and no plan is made yet.
    const waiting = new Promise<void>((served) =>
      setImmediate(() => {
        order.push(`waiting, ${legs.length} planned`);
        served();
      })
    );
    const whole = ask(Invoke.routeWays, 7, 157).then((route) => {
      order.push('ways');
      return route;
    });
    await waiting;
    expect(await whole).toBe(way);
    expect(order).toEqual(['waiting, 0 planned', 'ways']);
    expect(legs).toEqual([
      { from: '1/224', to: '7/157', options: { alternatives: true, first: false } }
    ]);
  });

  it('carries the name the destination goes by, and the plan as it was where it has none', async () => {
    const nickname = { name: 'Fungus Forest', area: 'Forest' } as never;
    const named = wired({ nameOf: (_id, room) => (room === '7/157' ? nickname : null) });
    expect(await named.ask(Invoke.routeTo, 7, 157)).toEqual({ ...way, arrival: nickname });
    expect(await named.ask(Invoke.routeWays, 7, 150)).toBe(way);
  });

  it("refuses with no realm data, an unplaced character, or the plan's own refusal", async () => {
    const reason = async (over: Partial<RouteReadHandlerDeps>): Promise<string | undefined> => {
      const { ask, legs } = wired(over);
      const route = await ask(Invoke.routeTo, 7, 157);
      expect(route.blocked).toBe(true);
      expect(route.steps).toEqual([]);
      // Nothing was planned for a character nobody could place.
      if (over.placed !== undefined || over.hasRooms !== undefined) expect(legs).toEqual([]);
      return route.reason;
    };
    const noRealm = await reason({ hasRooms: () => false });
    // A room that is no pair of whole numbers is planned to by neither read.
    for (const channel of [Invoke.routeTo, Invoke.routeWays]) {
      const { ask, legs } = wired();
      const bad = await ask(channel, 7.5, 157);
      expect(bad.blocked).toBe(true);
      expect(legs).toEqual([]);
    }
    const unplaced = await reason({
      placed: () =>
        Promise.resolve({
          character: { room: { map: null, number: null } } as never,
          leg: () => way
        })
    });
    const unloaded = await reason({ placed: () => Promise.resolve(undefined) });
    expect(noRealm).not.toBe(unplaced);
    expect(unloaded).toBe(unplaced);
    expect(
      await reason({
        placed: () =>
          Promise.resolve({
            character: { room: { map: 1, number: 224 } } as never,
            leg: () => 'no way there'
          })
      })
    ).toBe('no way there');
  });
});
