import { describe, expect, it } from 'vitest';

import { worldOf } from './realmFile';

/*
 * Ray, 2026-12-14: Festus, level 62, was planned 219 steps from the Redstone
 * Tunnel's dead end to Blackwood Forest and never told of the 8 through the
 * Negative Power Plane, whose portal into the forest wants level 70.
 */
describe('the shorter way a gate keeps the character off', () => {
  const portal = (to: string, min: number): Record<string, unknown> => ({
    say: ['go portal'],
    to,
    gates: [{ kind: 'level', min }]
  });
  /** A dead end with a portal into the plane, the plane's portal into the forest, and a road of 30 rooms round. */
  const world = (forestGate: Record<string, unknown>) =>
    worldOf(
      [
        {
          m: 1,
          r: 1,
          n: 'Redstone Tunnel, Dead-End',
          x: { n: { m: 1, r: 50 } },
          cmd: [portal('8/1', 40)]
        },
        { m: 8, r: 1, n: 'Negative Power Plane', x: { se: { m: 8, r: 2 } } },
        { m: 8, r: 2, n: 'Negative Power Plane', x: { nw: { m: 8, r: 1 } }, ...forestGate },
        ...Array.from({ length: 30 }, (_, i) => ({
          m: 1,
          r: 50 + i,
          n: 'Road',
          x: {
            s: i === 0 ? { m: 1, r: 1 } : { m: 1, r: 49 + i },
            n: i === 29 ? { m: 17, r: 1 } : { m: 1, r: 51 + i }
          }
        })),
        { m: 17, r: 1, n: 'Blackwood Forest', x: { s: { m: 1, r: 79 } } }
      ],
      { items: [{ id: 1419, n: 'black star key' }] }
    );
  const throughThePlane = { cmd: [portal('17/1', 70)] };

  it('is offered beside the walk, naming the level it wants', () => {
    const route = world(throughThePlane).route(
      '1/1',
      '17/1',
      { level: 62 },
      { alternatives: true }
    );
    expect(route.steps).toHaveLength(31);
    expect(route.closed?.blocked).toBe(true);
    expect(route.closed?.steps.map((step) => step.to)).toEqual(['8/1', '8/2', '17/1']);
    expect(route.closed?.blocks).toEqual([expect.objectContaining({ kind: 'level', level: 62 })]);
  });

  it('is the plan where the character meets the gate, and is not asked for a walk', () => {
    const graph = world(throughThePlane);
    const met = graph.route('1/1', '17/1', { level: 70 }, { alternatives: true });
    expect(met.steps).toHaveLength(3);
    expect(met.closed).toBeUndefined();
    expect(graph.route('1/1', '17/1', { level: 62 }).closed).toBeUndefined();
    const first = graph.route('1/1', '17/1', { level: 62 }, { alternatives: true, first: true });
    expect(first.closed).toBeUndefined();
  });

  it('is left to the ways that fetch where its gate is a key', () => {
    const keyed = { x: { nw: { m: 8, r: 1 }, u: { m: 17, r: 1, i: 'Key: 1419' } } };
    const traveller = { level: 62, keys: [], packKnown: true };
    const route = world(keyed).route('1/1', '17/1', traveller, { alternatives: true });
    expect(route.steps).toHaveLength(31);
    expect(route.closed).toBeUndefined();
  });
});
