import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import RoutePanel from '../RoutePanel';
import { mount } from '../../hooks/__tests__/mount';
import { stubRouteWindow } from './routeWindow';
import type { RouteSheet } from '@shared/routeLegs';
import type { Route, RouteStep, WorldRoom } from '@shared/world';

/* The panel's map is the whole way on screen, and the destination's own map only with no way to draw. */
describe('the route panel drawing the whole way', () => {
  beforeAll(stubRouteWindow);

  const panel = mount();
  afterEach(() => panel.unmount());

  const step = (from: string, to: string, direction: string): RouteStep =>
    ({
      from,
      to,
      direction,
      command: direction,
      name: 'Hallway',
      requirement: null,
      dark: false
    }) as RouteStep;
  const hall = { map: 2, room: 7, name: 'Hallway', exits: [] } as unknown as WorldRoom;
  const way: Route = {
    steps: [step('1/10', '1/11', 'e'), step('1/11', '2/6', 'u'), step('2/6', '2/7', 'e')],
    cost: 3,
    blocked: false
  };
  const sheet: RouteSheet = { floors: [], stretches: [] };

  async function drawn(route: Route, answer: RouteSheet | null, stopShort = false) {
    const load = vi.fn((_way: Route) => Promise.resolve(answer));
    const plan = Promise.resolve(route);
    panel.render(
      createElement(RoutePanel, {
        open: true,
        onClose: () => undefined,
        onSearch: () => Promise.resolve([]),
        onRoute: () => plan,
        onWays: () => plan,
        onWalk: () => new Promise(() => undefined),
        onCollectThenWalk: () => Promise.resolve(null),
        destination: hall,
        onLoadMap: () => new Promise(() => undefined),
        onLoadSheet: load,
        rooms: { finds: [], corpses: [] },
        onPeek: null,
        onPeekEnd: null
      } as unknown as Parameters<typeof RoutePanel>[0])
    );
    await act(async () => {
      await plan;
    });
    if (stopShort) {
      const chip = panel.root().find((node) => node.props.className === 'chip pick route-stop');
      await act(async () => chip.props.onClick());
    }
    // Both maps are memoised, so each is found by what only it is handed.
    const maps = panel.root().findAll((node) => node.props.sheet === sheet && 'full' in node.props);
    const place = panel
      .root()
      .findAll((node) => node.props.name === 'route' && 'load' in node.props);
    return { load, map: maps[0] ?? null, place: place[0] ?? null };
  }

  it('asks for the way on screen whole and draws it from its first step', async () => {
    const { load, map, place } = await drawn(way, sheet);
    expect(load.mock.lastCall?.[0].steps).toEqual(way.steps);
    expect(map?.props.steps).toEqual(way.steps);
    expect(place).toBeNull();
  });

  it('asks once for a way answered again with the same steps', async () => {
    // `onRoute` and `onWays` both answered above; the second is the same way.
    expect((await drawn(way, sheet)).load).toHaveBeenCalledTimes(1);
  });

  it('ends a room short with Stop before entering on, where the walk ends', async () => {
    const { map } = await drawn(way, sheet, true);
    expect(map?.props.steps).toEqual(way.steps.slice(0, -1));
  });

  it('draws the map around the destination where the way cannot be drawn', async () => {
    const { map, place } = await drawn(way, null);
    expect(map).toBeNull();
    expect(place?.props.centre).toBe('2/7');
  });

  it('draws the way a gate keeps the character off', async () => {
    const { load } = await drawn({ ...way, blocked: true }, sheet);
    expect(load.mock.lastCall?.[0].steps).toEqual(way.steps);
  });

  it('looks up some stairs and comes back to the way as it was left', async () => {
    const { map } = await drawn(way, sheet);
    act(() => map?.props.onLook({ to: '3/1' }));
    const looking = panel
      .root()
      .find((node) => node.props.name === 'route' && 'load' in node.props);
    expect(looking.props.centre).toBe('3/1');
    // The way's map is kept behind it, so its page is.
    expect(map?.props.steps).toEqual(way.steps);
    const back = panel.root().find((node) => node.props.className === 'chip pick map-back');
    act(() => back.props.onClick());
    expect(
      panel.root().findAll((node) => node.props.name === 'route' && 'load' in node.props)
    ).toEqual([]);
  });

  it('gives the map the whole panel and takes it back', async () => {
    const { map } = await drawn(way, sheet);
    const form = () => panel.root().find((node) => node.type === 'form');
    act(() => map?.props.onFull(true));
    expect(form().props['data-full-map']).toBe('true');
    act(() => map?.props.onFull(false));
    expect(form().props['data-full-map']).toBeUndefined();
  });
});
