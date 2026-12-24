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
 * way. A way through a portal the character asks about is walked only once
 * its tick is ticked, and the press carries the agreement.
 */
describe('the route panel on a way through a portal', () => {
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
    const onPassPortals = vi.fn((_portals: PortalPass[]) => undefined);
    const answer = Promise.resolve(plan);
    panel.render(
      createElement(RoutePanel, {
        open: true,
        onClose: () => undefined,
        onSearch: () => Promise.resolve([]),
        onRoute: () => answer,
        onWays: () => answer,
        onWalk,
        onPassPortals,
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
      await answer;
    });
    return { onWalk, onPassPortals };
  }

  const find = (where: (node: ReactTestInstance) => boolean): ReactTestInstance =>
    panel.root().find(where);
  const walkButton = (): ReactTestInstance =>
    find((node) => node.type === 'button' && node.props.className === 'primary');
  const tick = (which: 'data-agree' | 'data-keep'): ReactTestInstance =>
    find((node) => node.type === 'label' && node.props[which] !== undefined).find(
      (node) => node.type === 'input'
    );
  const check = (which: 'data-agree' | 'data-keep'): void => {
    act(() => {
      tick(which).props.onChange({ target: { checked: true } });
    });
  };

  it('keeps Walk off until the portal is ticked, then walks it agreed', async () => {
    const { onWalk } = await drawn();
    expect(walkButton().props.disabled).toBe(true);
    check('data-agree');
    expect(walkButton().props.disabled).toBe(false);
    act(() =>
      find((node) => node.type === 'form').props.onSubmit({ preventDefault: () => undefined })
    );
    expect(onWalk).toHaveBeenCalledTimes(1);
    expect(onWalk.mock.calls[0]![0].portalsAgreed).toEqual(['7/5 go vortex']);
  });

  it("files the portal with Don't ask again on the press", async () => {
    const { onPassPortals } = await drawn();
    check('data-agree');
    check('data-keep');
    act(() =>
      find((node) => node.type === 'form').props.onSubmit({ preventDefault: () => undefined })
    );
    expect(onPassPortals).toHaveBeenCalledWith([vortex]);
  });

  it('puts the way around on screen, which asks nothing', async () => {
    await drawn();
    act(() =>
      find(
        (node) =>
          node.type === 'button' &&
          node.props.className === 'route-way' &&
          node.props.onClick !== undefined &&
          node.parent?.props.className === 'route-choice route-portal-ask'
      ).props.onClick()
    );
    expect(panel.root().findAll((node) => node.props['data-portals'] !== undefined)).toHaveLength(
      0
    );
    expect(walkButton().props.disabled).toBe(false);
  });
});
