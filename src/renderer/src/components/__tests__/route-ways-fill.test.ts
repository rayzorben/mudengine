import { createElement } from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import RoutePanel from '../RoutePanel';
import { mount } from '../../hooks/__tests__/mount';
import { stubRouteWindow } from './routeWindow';
import type { Route, RouteStep, WorldRoom } from '@shared/world';

/*
 * 2026-12-11: the panel opens on the way and the most direct way, and the
 * other ways land over them when main has planned them.
 */
describe('the route panel taking the other ways after the first', () => {
  beforeAll(stubRouteWindow);

  const panel = mount();
  afterEach(() => panel.unmount());

  const swamp = { map: 3, room: 782, name: 'Hazy Swamp', exits: [] } as unknown as WorldRoom;
  const step = (map: number, room: number, name: string): RouteStep =>
    ({
      from: `${map}/${room - 1}`,
      to: `${map}/${room}`,
      direction: 'e',
      command: 'e',
      name,
      requirement: null,
      dark: false
    }) as RouteStep;
  const direct: Route = {
    steps: [step(3, 781, 'Black Wasteland'), step(3, 782, 'Hazy Swamp')],
    cost: 2,
    blocked: false
  };
  const pier: Route = {
    steps: [1, 2, 3, 4, 5].map((i) => step(1, 1800 + i, 'Pier')),
    cost: 5,
    blocked: false
  };
  const low: Route = {
    steps: [1, 2, 3, 4, 5, 6].map((i) => step(2, 40 + i, 'Low Road')),
    cost: 6,
    blocked: false
  };
  const first: Route = { ...pier, direct };

  /** The panel on the swamp, its first read landed and its second in the test's hands. */
  async function drawn(): Promise<{ land(whole: Route): Promise<void>; fail(): Promise<void> }> {
    let resolve: (route: Route) => void = () => undefined;
    let reject: (error: Error) => void = () => undefined;
    const ways = new Promise<Route>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const answer = Promise.resolve(first);
    panel.render(
      createElement(RoutePanel, {
        open: true,
        onClose: () => undefined,
        onSearch: () => Promise.resolve([]),
        onRoute: () => answer,
        onWays: () => ways,
        onWalk: () => new Promise(() => undefined),
        onCollectThenWalk: () => Promise.resolve(null),
        destination: swamp,
        onLoadMap: () => new Promise(() => undefined),
        onLoadBoxes: () => new Promise(() => undefined),
        finds: [],
        onPeek: null,
        onPeekEnd: null
      } as unknown as Parameters<typeof RoutePanel>[0])
    );
    await act(async () => {
      await answer;
    });
    const settled = async (settle: () => void): Promise<void> => {
      await act(async () => {
        settle();
        await ways.catch(() => undefined);
      });
    };
    return {
      land: (whole) => settled(() => resolve(whole)),
      fail: () => settled(() => reject(new Error('no realm data')))
    };
  }

  const button = (where: (node: ReactTestInstance) => boolean): ReactTestInstance =>
    panel.root().find((node) => node.type === 'button' && where(node));
  /** The ways' cards, in the order drawn, each with whether it is the way on screen. */
  const cards = (): Array<[string, boolean]> =>
    panel
      .root()
      .findAll((node) => node.type === 'button' && node.props['data-way'] !== undefined)
      .map((node) => [node.props['data-way'], node.props['aria-pressed']]);
  /** How many notes say the other ways are still being planned. */
  const planning = (): number =>
    panel.root().findAll((node) => node.props.className === 'route-planning route-ways-planning')
      .length;

  it('draws the first read at once and says the other ways are coming', async () => {
    await drawn();
    expect(cards()).toEqual([
      ['direct', true],
      ['plan', false]
    ]);
    expect(planning()).toBe(1);
  });

  it('adds the other ways when they land, and keeps the way the reader picked meanwhile', async () => {
    const ways = await drawn();
    act(() => button((node) => node.props['data-way'] === 'plan').props.onClick());
    await ways.land({ ...first, another: low });
    expect(cards()).toEqual([
      ['direct', false],
      ['plan', true],
      ['another', false]
    ]);
    expect(planning()).toBe(0);
  });

  it('opens afresh where the plan itself moved between the two reads', async () => {
    const ways = await drawn();
    act(() => button((node) => node.props['data-way'] === 'plan').props.onClick());
    // The character moved: the plan is the low road now, and the pick was on the pier.
    await ways.land({ ...low, direct });
    expect(cards()).toEqual([
      ['direct', true],
      ['plan', false]
    ]);
    expect(planning()).toBe(0);
  });

  it('keeps the way on screen and says why where the other ways could not be planned', async () => {
    const ways = await drawn();
    await ways.fail();
    expect(cards()).toEqual([
      ['direct', true],
      ['plan', false]
    ]);
    expect(planning()).toBe(0);
    // Said in the rail, and never as a refusal of the way on screen.
    expect(panel.root().findAll((node) => node.props.className === 'route-refused')).toEqual([]);
    expect(
      panel.root().findAll((node) => node.props.className === 'route-ways-failed')
    ).toHaveLength(1);
  });

  /*
   * An answer with the other ways is of the plan it was asked beside. Each
   * case waits until what replaced that plan is drawn, then lands the old answer.
   */
  describe('and the other ways landing after their plan has gone', () => {
    const stair = { map: 7, room: 150, name: 'Grand Stair', exits: [] } as unknown as WorldRoom;
    const late: Route = { ...first, another: low };
    /** The plan that takes the first one's place: two cards, where the late answer would draw three. */
    const next: Route = { ...low, direct };
    const two = [
      ['direct', true],
      ['plan', false]
    ];

    /** The panel with each read and each walk in the test's hands. */
    function held(): {
      draw(open: boolean, destination: WorldRoom | null): void;
      reads: Array<(route: Route) => Promise<void>>;
      ways: Array<(route: Route) => Promise<void>>;
      walks: Array<(answer: unknown) => Promise<void>>;
    } {
      const hold = <T>(into: Array<(value: T) => Promise<void>>): Promise<T> => {
        let resolve: (value: T) => void = () => undefined;
        const pending = new Promise<T>((yes) => {
          resolve = yes;
        });
        into.push(async (value) => {
          await act(async () => {
            resolve(value);
            await pending;
          });
        });
        return pending;
      };
      const reads: Array<(route: Route) => Promise<void>> = [];
      const ways: Array<(route: Route) => Promise<void>> = [];
      const walks: Array<(answer: unknown) => Promise<void>> = [];
      const draw = (open: boolean, destination: WorldRoom | null): void =>
        panel.render(
          createElement(RoutePanel, {
            open,
            onClose: () => undefined,
            onSearch: () => Promise.resolve([]),
            onRoute: () => hold(reads),
            onWays: () => hold(ways),
            onWalk: () => hold(walks),
            onCollectThenWalk: () => Promise.resolve(null),
            destination,
            onLoadMap: () => new Promise(() => undefined),
            onLoadBoxes: () => new Promise(() => undefined),
            finds: [],
            onPeek: null,
            onPeekEnd: null
          } as unknown as Parameters<typeof RoutePanel>[0])
        );
      return { draw, reads, ways, walks };
    }

    it('keeps a newer plan as it was drawn', async () => {
      const { draw, reads, ways } = held();
      draw(true, swamp);
      await reads[0]!(first);
      draw(true, stair);
      await reads[1]!(next);
      // Positive control: the stair's plan was drawn, since its own other ways were asked for.
      expect(ways).toHaveLength(2);
      expect(cards()).toEqual(two);
      await ways[0]!(late);
      expect(cards()).toEqual(two);
      expect(planning()).toBe(1);
    });

    it('draws nothing on a panel closed since', async () => {
      const { draw, reads, ways } = held();
      draw(true, swamp);
      await reads[0]!(first);
      expect(cards()).toHaveLength(2);
      draw(false, null);
      // Positive control: the close took the plan off the panel.
      expect(cards()).toEqual([]);
      await ways[0]!(late);
      draw(true, null);
      expect(cards()).toEqual([]);
      expect(planning()).toBe(0);
    });

    it('keeps the plan main drew again at a walk press', async () => {
      const { draw, reads, ways, walks } = held();
      draw(true, swamp);
      await reads[0]!(first);
      expect(planning()).toBe(1);
      act(() => button((node) => node.props.className === 'route-run').props.onClick());
      await walks[0]!({ replanned: { route: next, demands: ['a lair'] } });
      // Positive control: the plan drawn again took the screen, so no other ways are awaited.
      expect(planning()).toBe(0);
      expect(cards()).toEqual(two);
      await ways[0]!(late);
      expect(cards()).toEqual(two);
    });
  });
});
