import { describe, expect, it } from 'vitest';
import { progressed } from '../ChosenRoute';
import type { RouteStep } from '../../../shared/world';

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
