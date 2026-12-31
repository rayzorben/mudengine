import { describe, expect, it } from 'vitest';

import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { Invoke } from '../../../shared/ipc';
import type { Route } from '../../../shared/world';
import type { Handler } from '../../host/Host';
import type { RouteReadPlanned } from '../../world/LapPlanner';
import type { RouteReadAsk } from '../../world/routeRead';
import type { RouteOptions } from '../../world/WorldGraph';
import { handleRouteReads, type RouteReadHandlerDeps } from '../routeReadHandlers';

const way: Route = { steps: [], cost: 3, blocked: false };

type ReadSession = NonNullable<Awaited<ReturnType<RouteReadHandlerDeps['placed']>>>;
type Leg = { from: string; to: string; options: RouteOptions };

/** A placed character at 1/224 whose reads end within the time, each answered by `leg`. */
function placedAt(
  leg: ReadSession['leg'],
  room: { map: number | null; number: number | null } = { map: 1, number: 224 }
): ReadSession {
  return {
    character: { room } as never,
    leg,
    routeReads: {
      routeWithin: (from, to, options) => leg(from, to, options),
      routeReadAsk: () => null,
      routeReadDone: (answer) => answer.route
    }
  };
}

/** The two handlers over one placed character at 1/224, and every leg asked of it. */
function wired(over: Partial<RouteReadHandlerDeps> = {}): {
  ask(channel: string, map: number, room: number): Promise<Route>;
  legs: Leg[];
  said: string[];
} {
  const handlers = new Map<string, Handler>();
  const legs: Leg[] = [];
  const said: string[] = [];
  handleRouteReads({
    transport: { handle: (channel, handler) => void handlers.set(channel, handler) },
    hasRooms: () => true,
    placed: () =>
      Promise.resolve(
        placedAt((from, to, options) => {
          legs.push({ from, to, options });
          return way;
        })
      ),
    nameOf: () => null,
    plan: () => null,
    record: (_id, text) => void said.push(text),
    ...over
  });
  return {
    ask: (channel, map, room) =>
      Promise.resolve(handlers.get(channel)!(null as never, 'soul', map, room)) as Promise<Route>,
    legs,
    said
  };
}

describe('the route panel reading the way to a room', () => {
  it('reads the ways it opens on first, from where the character stands', async () => {
    const { ask, legs } = wired();
    expect(await ask(Invoke.routeTo, 7, 157)).toBe(way);
    expect(legs).toEqual([
      { from: '1/224', to: '7/157', options: { alternatives: true, first: true, drawOn: true } }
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
      { from: '1/224', to: '7/157', options: { alternatives: true, first: false, drawOn: true } }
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
      placed: () => Promise.resolve(placedAt(() => way, { map: null, number: null }))
    });
    const unloaded = await reason({ placed: () => Promise.resolve(undefined) });
    expect(noRealm).not.toBe(unplaced);
    expect(unloaded).toBe(unplaced);
    expect(await reason({ placed: () => Promise.resolve(placedAt(() => 'no way there')) })).toBe(
      'no way there'
    );
  });
});

/*
 * Three route reads held the hosted client's thread 8.2 s, 3.1 s and 2.8 s in
 * three hours, nine characters' sockets waiting behind each (2026-12-16 UTC).
 */
describe('a route read that takes long', () => {
  const ask = { from: '1/224', to: '7/157' } as RouteReadAsk;
  const offThread: Route = { steps: [], cost: 9, blocked: false };
  const finished: Route = { ...offThread, fare: { copper: 5 } as never };

  /** A character whose read runs past the time, and what was asked of it. */
  function slow(): { session: ReadSession; within: number[]; legs: Leg[]; done: Route[] } {
    const within: number[] = [];
    const legs: Leg[] = [];
    const done: Route[] = [];
    const session: ReadSession = {
      character: { room: { map: 1, number: 224 } } as never,
      leg: (from, to, options) => {
        legs.push({ from, to, options });
        return way;
      },
      routeReads: {
        routeWithin: (_from, _to, _options, ms) => {
          within.push(ms);
          return null;
        },
        routeReadAsk: () => ask,
        routeReadDone: (answer) => {
          done.push(answer.route);
          return finished;
        }
      }
    };
    return { session, within, legs, done };
  }

  it('answers a read that ends within the time with no plan off the thread', async () => {
    const plans: RouteReadAsk[] = [];
    const {
      ask: read,
      legs,
      said
    } = wired({
      plan: (_id, asked) => {
        plans.push(asked);
        return Promise.resolve({ answer: { route: offThread, owed: [] }, on: 'worker' });
      }
    });
    expect(await read(Invoke.routeWays, 7, 157)).toBe(way);
    expect(legs).toHaveLength(1);
    expect(plans).toEqual([]);
    expect(said).toEqual([]);
  });

  it('holds the thread for the time, then has the read planned off it and finishes it here', async () => {
    const { session, within, legs, done } = slow();
    const plans: Array<{ id: string; ask: RouteReadAsk }> = [];
    let answer: (planned: RouteReadPlanned) => void = () => undefined;
    const { ask: read, said } = wired({
      placed: () => Promise.resolve(session),
      plan: (id, asked) => {
        plans.push({ id, ask: asked });
        return new Promise<RouteReadPlanned>((resolve) => (answer = resolve));
      }
    });
    const route = read(Invoke.routeWays, 7, 157);
    await new Promise<void>((turn) => setImmediate(() => setImmediate(turn)));
    // Out on the planner, and said before it went: nothing is finished or planned here meanwhile.
    expect(within).toEqual([DEFAULT_INTERNAL.tuning.world.routeReadMainMs]);
    expect(plans).toEqual([{ id: 'soul', ask }]);
    expect(said).toHaveLength(1);
    expect(done).toEqual([]);
    answer({ answer: { route: offThread, owed: [] }, on: 'worker' });
    expect(await route).toBe(finished);
    expect(done).toEqual([offThread]);
    expect(legs).toEqual([]);
    expect(said).toHaveLength(2);
  });

  /* A read the planner planned on this thread was recorded as planned off it (review, 2026-12-16). */
  it('records where the planner planned it, each place in its own words', async () => {
    const landed = new Set<string>();
    for (const on of ['worker', 'no-file', 'worker-failed', 'closing'] as const) {
      const { session } = slow();
      const { ask: read, said } = wired({
        placed: () => Promise.resolve(session),
        plan: () => Promise.resolve({ answer: { route: offThread, owed: [] }, on })
      });
      await read(Invoke.routeTo, 7, 157);
      expect(said).toHaveLength(2);
      // Less the time it took, which differs run to run.
      landed.add(said[1]!.replace(/\d+ ms$/, ''));
    }
    expect(landed.size).toBe(4);
  });

  it('plans it on the thread where there is no planner or no ask, and records which', async () => {
    const { session, legs } = slow();
    const noPlanner = wired({ placed: () => Promise.resolve(session) });
    expect(await noPlanner.ask(Invoke.routeTo, 7, 157)).toBe(way);
    expect(legs).toEqual([
      { from: '1/224', to: '7/157', options: { alternatives: true, first: true, drawOn: true } }
    ]);
    expect(noPlanner.said).toHaveLength(1);
    const worldless = slow();
    worldless.session.routeReads.routeReadAsk = () => null;
    const noAsk = wired({
      placed: () => Promise.resolve(worldless.session),
      plan: () => Promise.resolve({ answer: { route: offThread, owed: [] }, on: 'worker' })
    });
    expect(await noAsk.ask(Invoke.routeTo, 7, 157)).toBe(way);
    expect(noAsk.said).toHaveLength(1);
    expect(noAsk.said[0]).not.toBe(noPlanner.said[0]);
  });
});
