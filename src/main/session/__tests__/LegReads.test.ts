import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setTuning, tuning } from '../../app/tuning';
import { LegReads, type LegReadsParts } from '../LegReads';
import { RefusedLegs } from '../RefusedLegs';
import type { RouteReadPlanned } from '../../world/LapPlanner';
import type { RouteReadAsk } from '../../world/routeRead';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { Route } from '../../../shared/world';

const way = (cost: number, blocked = false): Route => ({ steps: [], cost, blocked });
const PLANNING = expect.objectContaining({ planning: true });

beforeEach(() => setTuning(DEFAULT_INTERNAL.tuning));

/*
 * Cretin, 2026-12-24: a leg only a log raft reaches held the thread every
 * character's socket is read on for 32.7 s after a restart.
 */
describe('a lap’s leg that takes long to plan', () => {
  function rig(quick: Route | null, worker = true) {
    let at = 'room and pack';
    const answers: Array<{
      resolve: (planned: RouteReadPlanned) => void;
      reject: (error: Error) => void;
    }> = [];
    const errands: LegReadsParts['errands'] = {
      legWithin: vi.fn(() => quick),
      legKeyNow: vi.fn((to) => `${at} ${to}`),
      legReadAsk: vi.fn(() => ({}) as RouteReadAsk),
      legReadDone: vi.fn((answer) => answer.route),
      planFromHere: vi.fn(() => way(99))
    };
    const plan = vi.fn(
      () =>
        new Promise<RouteReadPlanned>((resolve, reject) => void answers.push({ resolve, reject }))
    );
    const record = vi.fn();
    const legs = new LegReads({
      errands,
      ...(worker ? { worker: { plan, record } } : {})
    });
    const answer = async (route: Route): Promise<void> => {
      answers.shift()!.resolve({ answer: { route, owed: [] }, on: 'worker' });
      await Promise.resolve();
    };
    return {
      ask: (to = '9/1431') => legs.leg(to, {}, 'lap'),
      errands,
      plan,
      record,
      answer,
      fail: async () => {
        answers.shift()!.reject(new Error('gone'));
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
      move: () => (at = 'another room')
    };
  }

  it('is answered here where it is quick', () => {
    const { ask, plan, errands } = rig(way(3));
    expect(ask()).toEqual(way(3));
    expect(errands.legWithin).toHaveBeenCalledWith(
      tuning().world.routeReadMainMs,
      '9/1431',
      {},
      'lap'
    );
    expect(plan).not.toHaveBeenCalled();
  });

  it('goes to the worker once, says it is being planned, and is then the answer', async () => {
    const { ask, plan, errands, answer, record } = rig(null);
    expect(ask()).toEqual(PLANNING);
    expect(ask()).toEqual(PLANNING);
    expect(plan).toHaveBeenCalledTimes(1);
    await answer(way(7));
    expect(ask()).toEqual(way(7));
    expect(errands.planFromHere).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(2);
  });

  it('is asked afresh where the character moved or its pack changed', async () => {
    const { ask, plan, answer, move } = rig(null);
    ask();
    move();
    await answer(way(7));
    expect(ask()).toEqual(PLANNING);
    expect(plan).toHaveBeenCalledTimes(2);
  });

  it('is asked afresh where nobody came back for the answer in time', async () => {
    const { ask, plan, answer } = rig(null);
    ask();
    await answer(way(7));
    const later = Date.now() + tuning().world.refusedLegMs;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    expect(ask()).toEqual(PLANNING);
    clock.mockRestore();
    expect(plan).toHaveBeenCalledTimes(2);
  });

  it('keeps two legs asked in turn apart', async () => {
    const { ask, plan, answer } = rig(null);
    ask('1/1');
    ask('1/2');
    ask('1/1');
    expect(plan).toHaveBeenCalledTimes(2);
    await answer(way(1));
    await answer(way(2));
    expect(ask('1/2')).toEqual(way(2));
    expect(ask('1/1')).toEqual(way(1));
  });

  it('is planned here with no worker, and where the worker fails', async () => {
    expect(rig(null, false).ask()).toEqual(way(99));
    const { ask, fail } = rig(null);
    ask();
    await fail();
    expect(ask()).toEqual(way(99));
  });
});

describe('a refusal that took long to plan', () => {
  it('answers the same ask until its time is up, and only where it took long', () => {
    let now = 0;
    const kept = new RefusedLegs(() => now);
    const slow = tuning().world.routeReadMainMs;
    const refused = way(0, true);
    kept.keep(() => 'quick', refused, slow - 1);
    kept.keep(() => 'found', way(5), slow);
    kept.keep(() => 'raft', refused, slow);
    expect(kept.get(() => 'quick')).toBeNull();
    expect(kept.get(() => 'found')).toBeNull();
    expect(kept.get(() => 'raft')).toBe(refused);
    expect(kept.get(() => 'raft from another room')).toBeNull();
    now = tuning().world.refusedLegMs;
    expect(kept.get(() => 'raft')).toBeNull();
  });
});
