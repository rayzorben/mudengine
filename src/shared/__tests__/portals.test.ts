import { describe, expect, it } from 'vitest';

import {
  agreedTo,
  portalPasses,
  portalsAskedOn,
  portalsToAsk,
  portalsUnagreed,
  withPasses,
  type PortalAsking
} from '../portals';
import type { Route, RouteStep } from '../world';

/* Issue 29: a player kept walking into the vortex without seeing it on the way. */
describe('asking before a portal', () => {
  const step = (from: string, to: string, command: string, direction = 'portal'): RouteStep =>
    ({ from, to, command, direction, name: `room ${to}`, requirement: null }) as RouteStep;
  const steps = [
    step('7/1', '7/5', 'e', 'e'),
    step('7/5', '3/1', 'Go Vortex'),
    step('3/1', '1/1', 'sys go sil'),
    step('1/1', '1/2', 'n', 'n')
  ];
  const route = { steps, cost: 4, blocked: false } as Route;
  const towns = new Set(['sys go sil']);
  const asking: PortalAsking = { askPortals: true, portalsWithoutAsking: [] };
  const vortex = { room: '7/5', say: 'go vortex', lands: 'room 3/1', step: 1 };

  it('asks about each room portal on the way, never a town', () => {
    expect(portalsToAsk(steps, asking, towns, undefined)).toEqual([vortex]);
  });

  /* Ray, 2026-12-23, after Balthazar was asked about another portal: "ONLY VORTEX AND NPP PORTALS". */
  it('asks only about a vortex and the Negative Power Plane, never a hole', () => {
    const named = (from: string, to: string, command: string, name: string): RouteStep =>
      ({ ...step(from, to, command), name }) as RouteStep;
    const ways = [
      named('2/1', '2/2', 'go hole', 'Cave'),
      named('2/2', '8/1', 'go portal', 'Negative Power Plane'),
      named('8/1', '8/9', 'go portal', 'Blackwood Forest'),
      named('8/9', '8/10', 'go portal', 'Clearing')
    ];
    expect(portalsToAsk(ways, asking, towns, 'Tunnel').map((portal) => portal.step)).toEqual([
      1, 2
    ]);
    // Standing in the plane, its way out is the first step, said in the room no step names.
    const out = ways.slice(2);
    expect(portalsToAsk(out, asking, towns, 'Negative Power Plane')).toHaveLength(1);
    expect(portalsToAsk(out, asking, towns, 'Clearing')).toEqual([]);
  });

  it('asks nothing with asking off, or about a portal gone through unasked', () => {
    expect(portalsToAsk(steps, { ...asking, askPortals: false }, towns, undefined)).toEqual([]);
    const passed = {
      ...asking,
      portalsWithoutAsking: [{ room: '7/5', say: 'go vortex', lands: '' }]
    };
    expect(portalsToAsk(steps, passed, towns, undefined)).toEqual([]);
  });

  it('counts a portal agreed to by the press as answered', () => {
    expect(portalsUnagreed(route, asking, towns, undefined)).toEqual([vortex]);
    expect(portalsUnagreed(agreedTo(route, [vortex]), asking, towns, undefined)).toEqual([]);
  });

  it('reads only the portals a shorter walk reaches', () => {
    const laid = { ...route, portalsToAsk: [vortex] };
    expect(portalsAskedOn(laid)).toEqual([vortex]);
    expect(portalsAskedOn({ ...laid, steps: steps.slice(0, 1) })).toEqual([]);
  });

  it('reads the list from a file, a row once, dropping what is not a portal', () => {
    expect(
      portalPasses([
        { room: '7/5', say: 'Go Vortex ', lands: 'Dreary Village' },
        { room: '7/5', say: 'go vortex', lands: 'twice' },
        { room: 'nowhere', say: 'go vortex' },
        { room: '8/1292', say: '' },
        'go portal'
      ])
    ).toEqual([{ room: '7/5', say: 'go vortex', lands: 'Dreary Village' }]);
    expect(portalPasses(null)).toEqual([]);
  });

  it('adds a portal once to the list in effect', () => {
    const kept = [{ room: '7/5', say: 'go vortex', lands: 'room 3/1' }];
    expect(withPasses(kept, [vortex])).toEqual(kept);
    expect(withPasses([], [vortex])).toEqual(kept);
  });
});
