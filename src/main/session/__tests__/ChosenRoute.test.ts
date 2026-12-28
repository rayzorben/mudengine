import { describe, expect, it } from 'vitest';
import { ChosenRoute, progressed, type ChosenRouteParts } from '../ChosenRoute';
import { at } from '../../automation/walk/__tests__/walking';
import type { Route, RouteStep } from '../../../shared/world';

const step = (from: string, to: string, scatter = false): RouteStep =>
  ({
    from,
    to,
    direction: 'n',
    command: 'n',
    name: to,
    requirement: null,
    ...(scatter ? { scatter: {} } : {})
  }) as RouteStep;

// 1/1 to 1/2, a draw at 1/2 meant to land in 1/3, then on to 1/4.
const steps = [step('1/1', '1/2'), step('1/2', '1/3', true), step('1/3', '1/4')];

describe('how far along the chosen route the character has come', () => {
  it('is the step that starts in the room of the route it stands in', () => {
    expect(progressed(steps, 0, '1/1', '1/2')).toBe(1);
  });

  it('is the end in the last room', () => {
    expect(progressed(steps, 0, '1/3', '1/4')).toBe(3);
  });

  it('stays where it was off the route, never going back', () => {
    expect(progressed(steps, 1, '1/1', '9/9')).toBe(1);
    expect(progressed(steps, 2, '9/9', '1/1')).toBe(2);
  });

  it('takes a draw it left, wherever the realm put it, so it is not drawn again', () => {
    expect(progressed(steps, 1, '1/2', '5/5')).toBe(2);
  });
});

describe('a chosen route that stops before a room past a draw', () => {
  const landing = { spell: 923, name: 'bridge jump', map: 1, low: 2590, high: 2594 };
  const route = {
    steps: [
      step('1/1', '1/2'),
      { ...step('1/2', '9/9'), scatter: { landing, rooms: 5, moves: 3 } }
    ],
    cost: 2,
    blocked: false,
    stopsBefore: '9/9'
  } as Route;
  const chosen = (): ChosenRoute =>
    new ChosenRoute({
      nearestAhead: (ahead: ReadonlyMap<string, number>) => {
        const [room, at] = [...ahead][0]!;
        return { room, at };
      },
      refused: () => new Set(),
      uses: () => new Set(),
      everyone: () => new Set(),
      portalsOf: () => new Set(),
      itemName: () => undefined,
      notice: () => {}
    } as unknown as ChosenRouteParts);

  it('is joined with the draw kept, and past it stops a room short', () => {
    const way = chosen();
    way.choose(route, at(1, 1));
    const plan = () => 'not asked';
    expect((way.planOn('9/9', at(1, 1), plan) as Route).steps).toHaveLength(2);
    way.observe(at(1, 2));
    const on = way.planOn(
      '9/9',
      at(1, 2592),
      () =>
        ({ steps: [step('1/2592', '9/8'), step('9/8', '9/9')], cost: 2, blocked: false }) as Route
    ) as Route;
    expect(on.steps.map((one) => one.to)).toEqual(['9/8']);
    expect(on.stopsBefore).toBe('9/9');
  });
});
