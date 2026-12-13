import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { StopArrival } from '../StopArrival';
import { EMPTY_CHARACTER, NO_COINS, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import type { ItemEntity } from '../../../shared/entities';
import type { Route } from '../../../shared/world';

const shell = {
  name: 'giant crab shell',
  source: 'wire',
  slot: null,
  equipped: false,
  charges: null
} as ItemEntity;

const automation = (over: Partial<AutomationConfig> = {}): AutomationConfig => ({
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 },
  stash: { items: [{ name: 'giant crab shell', keep: 0, where: 'every' }], coinsUpTo: 'copper' },
  ...over
});

function carrying(shells: number, copper: number | null): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    inventory: {
      ...base.inventory,
      items: Array.from({ length: shells }, () => shell),
      coins: { ...NO_COINS, copper }
    }
  };
}

let sent: string[];
let held: number;
let released: number;
let queue: CommandQueue;
let current: CharacterState;
let config: AutomationConfig;

const arrival = (): StopArrival =>
  new StopArrival(queue, {
    here: () => '16/289',
    routeTo: () => ({ steps: [], cost: 0, blocked: true }) as Route,
    walk: () => null,
    pace: () => 'walking',
    state: () => current,
    config: () => config,
    hold: () => void (held += 1),
    release: () => void (released += 1)
  });

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  held = 0;
  released = 0;
  config = automation();
  queue = new CommandQueue(config, { send: (command) => sent.push(command) });
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

describe('arriving at a stop', () => {
  it('sends its commands', () => {
    current = carrying(0, null);
    arrival().arrived({ room: 'Sandbar 16/289', commands: ['search'] });
    expect(sent).toEqual(['search']);
  });

  it('hides each marked item, holding the lap until the pack says so, and leaves coin unsent', () => {
    current = carrying(2, 40);
    const stop = arrival();
    stop.arrived({ room: 'Sandbar 16/289', stash: true });
    expect(held).toBe(1);
    expect(sent).toEqual(['hide giant crab shell']);
    current = carrying(1, 40);
    stop.onCharacter(current);
    current = carrying(0, 40);
    stop.onCharacter(current);
    expect(sent).toEqual(['hide giant crab shell', 'hide giant crab shell']);
    expect(released).toBe(1);
    expect(stop.busy).toBe(false);
  });

  it('puts a stash point down when the lap stops', () => {
    current = carrying(3, null);
    const stop = arrival();
    stop.arrived({ room: 'Sandbar 16/289', stash: true });
    stop.reset();
    expect(released).toBe(1);
    expect(stop.busy).toBe(false);
    stop.onCharacter(carrying(2, null));
    expect(sent).toEqual(['hide giant crab shell']);
  });

  it('puts a stash point down when automation goes off', () => {
    current = carrying(3, null);
    const stop = arrival();
    stop.arrived({ room: 'Sandbar 16/289', stash: true });
    stop.configure(false);
    expect(stop.busy).toBe(false);
    stop.arrived({ room: 'Sandbar 16/289', stash: true });
    expect(sent).toEqual(['hide giant crab shell']);
  });

  it('sends nothing with automation switched off', () => {
    config = automation({ enabled: false });
    current = carrying(2, 40);
    arrival().arrived({ room: 'Sandbar 16/289', stash: true, commands: ['search'] });
    expect(sent).toEqual([]);
  });
});
