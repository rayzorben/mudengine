import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Traveller } from '../../Router';
import { WorldGraph } from '../../WorldGraph';
import { leverTurns, type LeverTurnRealm } from '../leverTurn';
import { pullFirstPays } from '../../../../shared/walk';
import { edgeKey, type RoomId } from '../../../../shared/world';

/*
 * Where a walk turns off for a lever before its way (todo 20261221-1838-01),
 * on the shipped Paradigm realm. The rooms are the ones the todo's measure
 * (`todo/20261221-1838-01-prepull-measure.ts`) put in each group.
 */
describe('the turn off for a lever, as shipped', () => {
  const graph = WorldGraph.load(path.resolve('resources/world/paradigm.jsonl.gz'));
  const walker: Traveller = { level: 30, keys: [], packKnown: true };
  const realm: LeverTurnRealm = {
    leversFor: (room, direction) => graph.leversFor(room, direction),
    sweep: (from, rooms, traveller) => graph.sweepTo(from, rooms, traveller)
  };
  const turnsOn = (from: RoomId, to: RoomId, traveller = walker) => {
    const route = graph.route(from, to, traveller);
    const turns = graph.asking(() => leverTurns(realm, route.steps, traveller));
    return turns.map(({ at, door }) => ({
      at: route.steps[at]!.from,
      door: edgeKey(route.steps[door]!.from, route.steps[door]!.direction)
    }));
  };

  // Crypt, Stone Hallway 1/1056 north: two levers in rooms off to one side.
  it('turns off for the Crypt’s levers before trying the passage', () => {
    expect(turnsOn('1/1030', '1/1063')).toEqual([{ at: '1/1030', door: '1/1056|n' }]);
  });

  // Bristlewood 14/3456 north: the carved tree is on the way in.
  it('twists the knot on the way to the dead end', () => {
    expect(turnsOn('14/3446', '14/3457')).toEqual([{ at: '14/3446', door: '14/3456|n' }]);
  });

  // White Marble 6/878 west: the Ancestral Tomb is past the corridor; the door is looked at first.
  it('makes no turn where the lever is past the way', () => {
    expect(turnsOn('6/868', '6/919')).toEqual([]);
  });

  // Mutant: a way this traveller has opened is turned off for again.
  it('makes no turn for a way already opened', () => {
    const opened: Traveller = { ...walker, opened: new Set(['1/1056|n']) };
    expect(turnsOn('1/1030', '1/1063', opened)).toEqual([]);
  });
});

describe('pullFirstPays', () => {
  it('pulls first wherever the turn off adds nothing', () => {
    expect(pullFirstPays(0, 20, 0.5)).toBe(true);
  });

  it('weighs the turn off against the round by the chance the way is open', () => {
    // Shut, saves 20 − 8 = 12; open, wastes 8.
    expect(pullFirstPays(8, 20, 0.1)).toBe(true);
    expect(pullFirstPays(8, 20, 0.7)).toBe(false);
  });

  it('never pulls first where the turn off costs the whole round', () => {
    expect(pullFirstPays(20, 20, 0.1)).toBe(false);
  });
});
