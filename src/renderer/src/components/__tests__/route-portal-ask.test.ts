import { createElement } from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import RoutePanel from '../RoutePanel';
import { mount } from '../../hooks/__tests__/mount';
import { stubRouteWindow } from './routeWindow';
import type { PortalPass } from '@shared/portals';
import type { WalkStart } from '@shared/movement';
import type { Route, RouteStep, WorldRoom } from '@shared/world';

/*
 * Issue 29: a player kept walking into the vortex without seeing it on the
 * way. A way through one is walked only by *Use this vortex and remember*,
 * whose press carries the agreement; *Disable routes through vortex* turns
 * the setting on and plans the room again (Ray's two-button mockup).
 */
describe('the route panel on a way through a vortex', () => {
  beforeAll(stubRouteWindow);

  const panel = mount();
  afterEach(() => panel.unmount());

  const village = { map: 3, room: 2, name: 'Dreary Village', exits: [] } as unknown as WorldRoom;
  const step = (from: string, to: string, command: string, direction: string): RouteStep =>
    ({ from, to, direction, command, name: to, requirement: null, dark: false }) as RouteStep;
  const vortex = { room: '7/5', say: 'go vortex', lands: '3/1', step: 0 };
  const around: Route = {
    steps: [
      step('7/5', '7/6', 'e', 'e'),
      step('7/6', '7/7', 'e', 'e'),
      step('7/7', '3/2', 's', 's')
    ],
    cost: 3,
    blocked: false
  };
  const plan: Route = {
    steps: [step('7/5', '3/1', 'go vortex', 'portal'), step('3/1', '3/2', 's', 's')],
    cost: 2,
    blocked: false,
    portalsToAsk: [vortex],
    roundPortal: around
  };

  async function drawn() {
    const onWalk = vi.fn((_route: Route, _run: boolean) => new Promise<WalkStart>(() => undefined));
    const pass = vi.fn((_portals: PortalPass[]) => undefined);
    // Every read is the vortex way until vortexes are off, then the way around.
    let off = false;
    const avoid = vi.fn(() => {
      off = true;
      return Promise.resolve(null);
    });
    const onRoute = vi.fn((_room: WorldRoom) => Promise.resolve(off ? around : plan));
    panel.render(
      createElement(RoutePanel, {
        open: true,
        onClose: () => undefined,
        onSearch: () => Promise.resolve([]),
        onRoute,
        onWays: (room: WorldRoom) => onRoute(room),
        onWalk,
        vortex: { pass, avoid },
        onCollectThenWalk: () => Promise.resolve(null),
        destination: village,
        onLoadMap: () => new Promise(() => undefined),
        onLoadSheet: () => new Promise(() => undefined),
        finds: [],
        onPeek: null,
        onPeekEnd: null
      } as unknown as Parameters<typeof RoutePanel>[0])
    );
    await act(async () => {
      await Promise.resolve();
    });
    return { onWalk, pass, avoid, onRoute };
  }

  const find = (where: (node: ReactTestInstance) => boolean): ReactTestInstance =>
    panel.root().find(where);
  const walkButton = (): ReactTestInstance =>
    find((node) => node.type === 'button' && node.props.className === 'primary');
  const answer = (which: 'take' | 'avoid'): ReactTestInstance =>
    find((node) => node.type === 'button' && node.props['data-answer'] === which);
  const asking = (): number =>
    panel.root().findAll((node) => node.props['data-portals'] !== undefined).length;

  it('keeps Walk off, and Use this vortex and remember walks it agreed and kept', async () => {
    const { onWalk, pass } = await drawn();
    expect(asking()).toBe(1);
    expect(walkButton().props.disabled).toBe(true);
    act(() => answer('take').props.onClick());
    expect(pass).toHaveBeenCalledWith([vortex]);
    expect(onWalk).toHaveBeenCalledTimes(1);
    expect(onWalk.mock.calls[0]![0].portalsAgreed).toEqual(['7/5 go vortex']);
  });

  it('turns vortexes off and plans the room again with Disable routes through vortex', async () => {
    const { avoid, onRoute, onWalk } = await drawn();
    const reads = onRoute.mock.calls.length;
    await act(async () => {
      answer('avoid').props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(avoid).toHaveBeenCalledTimes(1);
    expect(onRoute.mock.calls.length).toBeGreaterThan(reads);
    expect(asking()).toBe(0);
    expect(
      panel.root().findAll((node) => node.props.className === 'route-vortex-off')
    ).toHaveLength(1);
    expect(walkButton().props.disabled).toBe(false);
    expect(onWalk).not.toHaveBeenCalled();
  });
});
