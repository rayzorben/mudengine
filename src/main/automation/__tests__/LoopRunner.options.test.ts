/**
 * LoopRunner: a stop's own options (issue 11) — Stop Before Entering, Rest Up
 * Here, Don't Rest Here, Don't Attack Here, the loop's avoided rooms, and the
 * arrival hand-off. Helpers and hooks: `LoopRunner.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { LoopRunner } from '../LoopRunner';
import type { CharacterState } from '../../../shared/character';
import type { Loop, LoopStop } from '../../../shared/loops';
import type { RoomId, Route } from '../../../shared/world';
import { planner, state, useLoopRunnerHarness } from './LoopRunner.harness';

useLoopRunnerHarness();

const twoSteps = (name: string): Route => ({
  steps: [
    {
      from: '1/1',
      to: '1/2',
      direction: 'n',
      command: 'n',
      name: 'Hall',
      requirement: null,
      dark: false
    },
    { from: '1/2', to: '1/10', direction: 'e', command: 'e', name, requirement: null, dark: false }
  ],
  cost: 2,
  blocked: false
});

const hurt = state({ vitals: { ...state().vitals, hp: 10, hpMax: 100 } });
const whole = state({ vitals: { ...state().vitals, hp: 100, hpMax: 100 } });

describe('a stop that says stop before entering', () => {
  const sandbar: Loop = {
    name: 'Sandbar',
    stops: [{ room: 'Arena', stopBefore: true }, { room: 'Road' }]
  };

  it('walks to the room before it, stops there, and walks in on Resume', () => {
    const routes: Route[] = [];
    const { planner: p } = planner({
      routeTo: (stop) => twoSteps(stop.name),
      walk: (r) => {
        routes.push(r);
        return null;
      }
    });
    const runner = new LoopRunner(p, {});
    runner.start(sandbar, state());
    expect(routes.at(-1)?.steps.map((step) => step.to)).toEqual(['1/2']);
    runner.onWalkEnded(true, null, state());
    expect(runner.progress.status).toBe('stopped');
    runner.resume(state(), 'player');
    expect(routes.at(-1)?.steps.map((step) => step.to)).toEqual(['1/2', '1/10']);
  });

  it('stops at once when it already stands one step away', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(sandbar, state());
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('stopped');
  });
});

describe('a stop that says rest up here', () => {
  const camp: Loop = { name: 'Camp', stops: [{ room: 'Arena', rest: 'full' }, { room: 'Road' }] };

  it('holds the dwell and asks for a rest to full until health is whole', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(camp, state());
    runner.onWalkEnded(true, null, hurt);
    expect(runner.restFullWait()).toEqual({ name: 'Arena', wait: { health: 1, mana: 1 } });
    vi.advanceTimersByTime(60_000);
    runner.onCharacter(hurt);
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(whole);
    expect(runner.restFullWait()).toBeNull();
    vi.advanceTimersByTime(3_000);
    runner.onCharacter(whole);
    expect(walked).toEqual(['Arena', 'Road']);
  });
});

describe("a stop's rooms the lap treats apart", () => {
  const options: Loop = {
    name: 'Options',
    stops: [{ room: 'Arena', rest: 'never', attack: false }, { room: 'Road' }],
    avoid: ['Road']
  };

  it('never rests or opens a fight in its room, and routes round its avoided rooms', () => {
    let here: RoomId = '1/10';
    const avoided: ReadonlySet<RoomId>[] = [];
    const { planner: p } = planner({
      hereNow: () => here,
      routeTo: (stop, _kind, round) => {
        avoided.push(round);
        return twoSteps(stop.name);
      }
    });
    const runner = new LoopRunner(p, {});
    runner.start(options, state());
    expect(runner.restRefusedHere()).toBe('Arena');
    expect(runner.noAttackHere()).toBe('Arena');
    expect([...(avoided[0] ?? [])]).toEqual(['1/11']);
    here = '1/11';
    expect(runner.restRefusedHere()).toBeNull();
  });

  /* Soul's snake temple (2026-12-18): move-only while the running lap is in it, said once going in. */
  it('walks straight through a pass-through room while the lap runs, and says so once', () => {
    const said: string[] = [];
    const { planner: p } = planner();
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    const temple = (number: number): CharacterState =>
      state({ room: { ...state().room, map: 1, number, name: 'Temple' } });
    runner.start({ ...options, avoid: [], passThrough: ['Road'] }, state());
    expect(runner.runsThrough(temple(10))).toBe(false);
    expect(runner.runsThrough(temple(11))).toBe(true);
    runner.onCharacter(temple(11));
    runner.onCharacter(temple(11));
    expect(said.filter((text) => text.includes('Temple'))).toHaveLength(1);
    runner.stop('stopped');
    expect(runner.runsThrough(temple(11))).toBe(false);
  });

  it('walks past a room on a leg whose monsters all pay under the line, and fights at the stop', () => {
    const said: string[] = [];
    const spider = [{ name: 'forest spider', exp: 90, rounds: 2 }];
    const { planner: p } = planner({ passing: { figures: () => spider, roundSeconds: () => 5 } });
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    const room = (number: number, name: string): CharacterState =>
      state({ room: { ...state().room, map: 1, number, name } });
    runner.start({ ...options, avoid: [], passBelow: 420_000 }, state());
    // Positive control: the leg to the first stop is under way, so the wood between is passed.
    expect(runner.runsThrough(room(12, 'Wood'))).toBe(true);
    runner.onCharacter(room(12, 'Wood'));
    expect(said.filter((text) => text.includes('forest spider'))).toHaveLength(1);
    expect(runner.runsThrough(room(10, 'Arena'))).toBe(false);
    runner.onWalkEnded(true, null, room(10, 'Arena'));
    expect(runner.runsThrough(room(12, 'Wood'))).toBe(false);
  });

  it('says where each boss clock was read from the fight log', async () => {
    const said: string[] = [];
    const killed = Date.UTC(2026, 11, 18, 14, 2);
    const { planner: p } = planner({ killedAt: () => Promise.resolve(new Map([[0, killed]])) });
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    runner.start(
      { name: 'Bosses', stops: [{ room: 'Arena', every: 3600 }, { room: 'Road' }] },
      state()
    );
    await vi.waitFor(() => expect(said.some((text) => text.includes('Arena'))).toBe(true));
  });

  it('reads the boss clocks for a lap carried over from the last launch', async () => {
    const said: string[] = [];
    const killed = Date.UTC(2026, 11, 18, 14, 2);
    const bosses = { name: 'Bosses', stops: [{ room: 'Arena', every: 3600 }, { room: 'Road' }] };
    const first = new LoopRunner(planner().planner, {});
    first.start(bosses, state());
    const { planner: p } = planner({ killedAt: () => Promise.resolve(new Map([[0, killed]])) });
    const next = new LoopRunner(p, { notice: (text) => said.push(text) });
    next.carry(first.place!);
    await vi.waitFor(() =>
      expect(said.some((text) => text.includes('Arena') && text.includes(':'))).toBe(true)
    );
  });

  it('says once a visit that it walks on hurt from a room it never rests in', () => {
    const said: string[] = [];
    const { planner: p } = planner({ hereNow: () => '1/10' });
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    runner.start(options, state());
    runner.onWalkEnded(true, null, hurt);
    runner.onCharacter(hurt);
    runner.onCharacter(hurt);
    expect(said.filter((text) => text.includes('Arena') && text.includes('rest'))).toHaveLength(1);
  });

  it("tells the lap's stop to put down what it started when the lap stops", () => {
    let stopped = 0;
    const { planner: p } = planner();
    const runner = new LoopRunner(p, { stopped: () => void (stopped += 1) });
    runner.start(options, state());
    runner.stop('player');
    expect(stopped).toBe(1);
  });

  it('hands each arrival over, options and all', () => {
    const arrived: LoopStop[] = [];
    const { planner: p } = planner();
    const runner = new LoopRunner(p, { arrivedAt: (stop) => arrived.push(stop) });
    runner.start(
      { ...options, stops: [{ room: 'Arena', stash: true }, { room: 'Road' }] },
      state()
    );
    runner.onWalkEnded(true, null, state());
    expect(arrived).toEqual([{ room: 'Arena', stash: true }]);
  });
});
