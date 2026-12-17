import { describe, expect, it } from 'vitest';

import { worldOf } from './realmFile';

/*
 * Ray, 2026-12-16: Festus led three members from the Lost City to the Dark
 * Phoenix and was offered only the 167 steps through the Negative Power
 * Plane, whose portals want level 50 and 55, never the 275 by the treetops
 * and Storm Mountain. The members' levels were never asked about.
 */
describe('a level gate on the way, for a party', () => {
  /** Rooms on the road round, more than a portal unread is priced at. */
  const ROAD = 120;
  /** A portal into a plane wanting level 50, and the road round it. */
  const world = worldOf([
    {
      m: 1,
      r: 1,
      n: 'Dark Cave',
      x: { n: { m: 1, r: 1000 } },
      cmd: [{ say: ['go portal'], to: '8/1', gates: [{ kind: 'level', min: 50 }] }]
    },
    { m: 8, r: 1, n: 'Negative Power Plane', x: { se: { m: 17, r: 1 } } },
    ...Array.from({ length: ROAD }, (_, i) => ({
      m: 1,
      r: 1000 + i,
      n: 'Treetops',
      x: {
        s: i === 0 ? { m: 1, r: 1 } : { m: 1, r: 999 + i },
        n: i === ROAD - 1 ? { m: 17, r: 1 } : { m: 1, r: 1001 + i }
      }
    })),
    { m: 17, r: 1, n: 'Volcano, Near the Heart', x: { s: { m: 1, r: 999 + ROAD } } }
  ]);
  const plane = ['8/1', '17/1'];

  it('offers the way round the portal beside a plan every walker passes', () => {
    const route = world.route('1/1', '17/1', { level: 62, walkers: [55] }, { alternatives: true });
    expect(route.steps.map((step) => step.to)).toEqual(plane);
    expect(route.otherWay?.steps).toHaveLength(ROAD + 1);
    expect(route.otherWay?.steps.some((step) => step.to === '8/1')).toBe(false);
  });

  it('walks round the portal when a member is read below it, and names the portal as the closed way', () => {
    const route = world.route(
      '1/1',
      '17/1',
      { level: 62, walkers: [70, 45] },
      { alternatives: true }
    );
    expect(route.steps).toHaveLength(ROAD + 1);
    expect(route.closed?.steps.map((step) => step.to)).toEqual(plane);
    expect(route.closed?.blocks).toEqual([
      expect.objectContaining({ kind: 'level', level: 62, minLevel: 50, member: 45 })
    ]);
  });

  it("names a member's level on the closed way while the leader's is unread", () => {
    const route = world.route(
      '1/1',
      '17/1',
      { level: null, walkers: [45] },
      { alternatives: true }
    );
    expect(route.steps).toHaveLength(ROAD + 1);
    expect(route.closed?.blocks).toEqual([
      expect.objectContaining({ kind: 'level', level: null, member: 45 })
    ]);
  });

  it('keeps the portal unread, with the way round beside it, for a member nobody has read', () => {
    const route = world.route(
      '1/1',
      '17/1',
      { level: 62, walkers: [null] },
      { alternatives: true }
    );
    expect(route.steps.map((step) => step.to)).toEqual(plane);
    expect(route.cost).toBeGreaterThan(
      world.route('1/1', '17/1', { level: 62, walkers: [55] }).cost
    );
    expect(route.otherWay?.steps).toHaveLength(ROAD + 1);
  });
});
