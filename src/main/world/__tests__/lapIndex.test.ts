import { describe, expect, it } from 'vitest';

import { buildLapIndex, LapIndexCache, type PlanLegs } from '../lapIndex';
import { leg } from '../navigation/plan';
import { planRealmOf } from '../navigation/realm';
import type { WorldGraph } from '../WorldGraph';
import { worldOf } from './realmFile';

/** A corridor of `count` rooms on map 1, joined both ways. */
function corridor(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    m: 1,
    r: i + 1,
    n: `Room ${i + 1}`,
    x: {
      ...(i > 0 ? { w: { m: 1, r: i } } : {}),
      ...(i + 1 < count ? { e: { m: 1, r: i + 2 } } : {})
    }
  }));
}

/** A leg with every fight won, the shape the session's lap leg answers in. */
const legOf = (graph: WorldGraph) => (from: string, to: string) =>
  leg(
    planRealmOf(graph),
    { fight: () => ({ kind: 'win', survives: null }), affords: () => null },
    from,
    to,
    {}
  );

/** Each leg's rooms, as the route worker answers a batch. */
const batchOf =
  (each: (from: string, to: string) => ReturnType<ReturnType<typeof legOf>>): PlanLegs =>
  (legs) =>
    Promise.resolve(
      legs.map(([from, to]) => each(from, to).steps.flatMap((step) => [step.from, step.to]))
    );
const planOf = (graph: WorldGraph): PlanLegs => batchOf(legOf(graph));

const byId = (stop: { at: { map: number; room: number } | null }) =>
  stop.at === null ? null : `${stop.at.map}/${stop.at.room}`;

describe('the loops whose lap walks through a room', () => {
  it('finds a room between two stops', async () => {
    const graph = worldOf(corridor(5));
    const index = await buildLapIndex(
      [{ name: 'along', stops: [{ room: 'Room 1 1/1' }, { room: 'Room 5 1/5' }] }],
      byId,
      planOf(graph),
      () => false
    );
    expect(index?.through('1/3')).toEqual(['along']);
    expect(index?.through('1/1')).toEqual(['along']);
  });

  it('leaves out a loop with a stop the realm cannot settle, and names it', async () => {
    const graph = worldOf(corridor(3));
    const index = await buildLapIndex(
      [{ name: 'lost', stops: [{ room: 'Nowhere' }, { room: 'Room 3 1/3' }] }],
      byId,
      planOf(graph),
      () => false
    );
    expect(index?.through('1/2')).toEqual([]);
    expect(index?.unresolved).toEqual(['lost']);
  });

  it('stops when cancelled', async () => {
    const graph = worldOf(corridor(3));
    const index = await buildLapIndex(
      [{ name: 'along', stops: [{ room: 'Room 1 1/1' }, { room: 'Room 3 1/3' }] }],
      byId,
      planOf(graph),
      () => true
    );
    expect(index).toBeNull();
  });
});

describe('one session keeps its lap index', () => {
  const graph = worldOf(corridor(5));
  const loops = [{ name: 'along', stops: [{ room: 'Room 1 1/1' }, { room: 'Room 5 1/5' }] }];
  const counting = () => {
    let legs = 0;
    const planned = legOf(graph);
    return {
      legs: () => legs,
      planLegs: batchOf((from: string, to: string) => {
        legs += 1;
        return planned(from, to);
      })
    };
  };

  it('plans once while the realm, the loops and the traveller hold', async () => {
    const cache = new LapIndexCache();
    const legs = counting();
    const ask = { graph, loops, traveller: { level: 5 }, resolve: byId, planLegs: legs.planLegs };
    const first = await cache.index(ask);
    const again = await cache.index({ ...ask, loops: [...loops] });
    expect(first).toBe(again);
    expect(legs.legs()).toBe(2);
    expect(first?.through('1/3')).toEqual(['along']);
  });

  it('plans again when the traveller or the loops move', async () => {
    const cache = new LapIndexCache();
    const legs = counting();
    const ask = { graph, loops, traveller: { level: 5 }, resolve: byId, planLegs: legs.planLegs };
    await cache.index(ask);
    await cache.index({ ...ask, traveller: { level: 6 } });
    expect(legs.legs()).toBe(4);
    await cache.index({
      ...ask,
      traveller: { level: 6 },
      loops: [...loops, { name: 'b', stops: [] }]
    });
    expect(legs.legs()).toBe(6);
  });

  it('answers a stale ask from the build that replaced it', async () => {
    const cache = new LapIndexCache();
    const ask = { graph, loops, traveller: { level: 5 }, resolve: byId, planLegs: planOf(graph) };
    const waiting = cache.index(ask);
    const newer = cache.index({ ...ask, traveller: { level: 6 } });
    const [first, second] = await Promise.all([waiting, newer]);
    expect(first).not.toBeNull();
    expect(first).toBe(second);
  });

  it("answers a room once its map's loops are planned, the rest behind it", async () => {
    const twoMaps = worldOf([
      ...corridor(3),
      ...corridor(3).map((room) => ({
        ...room,
        m: 2,
        x: Object.fromEntries(
          Object.entries(room.x as Record<string, { r: number }>).map(([dir, to]) => [
            dir,
            { m: 2, r: to.r }
          ])
        )
      }))
    ]);
    const planned: string[] = [];
    const each = legOf(twoMaps);
    const planLegs = batchOf((from: string, to: string) => {
      planned.push(from);
      return each(from, to);
    });
    const shelf = [
      { name: 'first', stops: [{ room: 'Room 1 1/1' }, { room: 'Room 3 1/3' }] },
      { name: 'second', stops: [{ room: 'Room 1 2/1' }, { room: 'Room 3 2/3' }] }
    ];
    const cache = new LapIndexCache();
    const ask = { graph: twoMaps, loops: shelf, traveller: { level: 5 }, resolve: byId, planLegs };
    const soFar = await cache.near(ask, '2/2');
    expect(soFar?.names).toEqual(['second']);
    // The map-2 loop went out first; the map-1 loop may already be on its way.
    expect(planned[0]).toBe('2/1');
    const index = await cache.index(ask);
    expect(index?.through('1/2')).toEqual(['first']);
    expect(await cache.near(ask, '1/2')).toEqual({ names: ['first'], unresolved: [], left: 0 });
  });

  it('answers a waiting room ask with nothing once disposed', async () => {
    const cache = new LapIndexCache();
    let started!: () => void;
    const out = new Promise<void>((resolve) => (started = resolve));
    const planLegs: PlanLegs = (legs) => {
      started();
      return planOf(graph)(legs);
    };
    const ask = { graph, loops, traveller: { level: 5 }, resolve: byId, planLegs };
    const waiting = cache.near(ask, '1/3');
    await out;
    cache.dispose();
    expect(await waiting).toBeNull();
  });

  it('answers nothing once disposed', async () => {
    const cache = new LapIndexCache();
    const ask = { graph, loops, traveller: { level: 5 }, resolve: byId, planLegs: planOf(graph) };
    const waiting = cache.index(ask);
    cache.dispose();
    expect(await waiting).toBeNull();
    expect(await cache.index(ask)).toBeNull();
  });
});
