import { describe, expect, it } from 'vitest';
import { shortPlans } from '../shortPlans';
import { routeOf, stepOf } from './walking';
import type { WalkBound } from '../../../../shared/walk';
import type { RoomId, Route } from '../../../../shared/world';

/** 1/1 to 1/4 by 1/2 and 1/3, whatever was asked for. */
const whole = routeOf(stepOf(1, 2, 'e'), stepOf(2, 3, 'e'), stepOf(3, 4, 'e'));
const ends = (way: Route | string | undefined): string | undefined =>
  typeof way === 'object' ? way.steps.at(-1)?.to : way;
const bound = (to: RoomId, stopsBefore?: RoomId): WalkBound => ({ to, name: to, stopsBefore });

describe('the ways planned for a walk that stops before a room', () => {
  const fetched: Array<RoomId | undefined> = [];
  const plansOf = (walk: WalkBound | null) =>
    shortPlans(
      {
        replan: () => whole,
        routeBetween: () => whole,
        fetchAgain: (_items, _to, _kind, stopsBefore) => {
          fetched.push(stopsBefore);
          return true;
        }
      },
      () => walk
    );

  it('are cut before it, a way round a refused exit and a way back to a waited monster too', () => {
    const plans = plansOf(bound('1/4', '1/4'));
    expect(ends(plans.replan?.('1/4', 'lap'))).toBe('1/3');
    expect(ends(plans.replan?.('1/4', 'lap', { from: '1/1', direction: 'n' }))).toBe('1/3');
    expect(ends(plans.routeBetween?.('1/1', '1/4', 'walk'))).toBe('1/3');
    plans.fetchAgain?.([1], '1/4', 'join');
    expect(fetched).toEqual(['1/4']);
  });

  it('are cut before it on the way to the room before, come at through it', () => {
    const plans = plansOf(bound('1/4', '1/3'));
    expect(ends(plans.replan?.('1/4', 'lap'))).toBe('1/2');
    expect(ends(plans.routeBetween?.('1/1', '1/4', 'walk'))).toBe('1/2');
  });

  it("are whole to a lever's room, and where the walk stops before none", () => {
    expect(ends(plansOf(bound('1/9', '1/3')).replan?.('1/4', 'lap'))).toBe('1/4');
    expect(ends(plansOf(bound('1/4')).replan?.('1/4', 'lap'))).toBe('1/4');
    expect(ends(plansOf(null).replan?.('1/4', 'lap'))).toBe('1/4');
  });

  it('stay absent, or refused, as the session has them', () => {
    const walk = () => bound('1/4', '1/4');
    expect(shortPlans({}, walk).replan).toBeUndefined();
    expect(shortPlans({ replan: () => 'no way' }, walk).replan?.('1/4', 'walk')).toBe('no way');
  });
});
