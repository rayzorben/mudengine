/**
 * Helpers for the LoopRunner tests.
 */
import { afterEach, beforeEach, vi } from 'vitest';
import { LoopRunner, type LoopPlanner } from '../LoopRunner';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { Loop } from '../../../shared/loops';
import type { Route } from '../../../shared/world';

export const loop: Loop = { name: 'Arena', stops: [{ room: 'Arena' }, { room: 'Road' }] };

export const route = (name: string): Route => ({
  steps: [
    { from: '1/1', to: '1/2', direction: 'n', command: 'n', name, requirement: null, dark: false }
  ],
  cost: 1,
  blocked: false
});

export function state(over: Partial<CharacterState> = {}): CharacterState {
  return { ...structuredClone(EMPTY_CHARACTER), phase: 'in-game', ...over };
}

/** A planner that records what was asked for and answers as told. */
export function planner(over: Partial<LoopPlanner> = {}) {
  const walked: string[] = [];
  const stood: string[] = [];
  const base: LoopPlanner = {
    routeTo: (stop) => route(stop.name),
    walk: (r) => {
      walked.push(r.steps.at(-1)!.name);
      return null;
    },
    standStill: (reason) => stood.push(reason),
    here: () => false,
    moveInFlight: () => false,
    restInFlight: () => false,
    walking: () => false,
    // The stops of the fixture loop, so what the map would mark is testable
    // without a realm behind it.
    roomOf: (stop) => (stop.name === 'Arena' ? '1/10' : stop.name === 'Road' ? '1/11' : null),
    hereNow: () => '1/1',
    onLeg: () => false,
    onTheGround: () => false,
    ...over
  };
  return { planner: base, walked, stood };
}

/** Reach the stop being walked to and wait out its dwell, so the lap heads for the next. */
export function reachNext(runner: LoopRunner): void {
  runner.onWalkEnded(true, null, state());
  vi.advanceTimersByTime(2_100);
}

/** The hooks every LoopRunner test file runs under. */
export function useLoopRunnerHarness(): void {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
}
