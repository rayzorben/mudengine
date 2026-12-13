import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Traveller } from '../../Router';
import { WorldGraph } from '../../WorldGraph';
import { stepOutOf, type StepOutParts } from '../stepOut';

/*
 * The user, 2026-12-12: the golden lion key can be gone before it is picked
 * up, and a player steps back a room and walks in again for the floating key,
 * the resident of 12/2005 (`Rooms.NPC` 598).
 */
describe("the room a hunt for a resident's drop steps out to, as shipped", () => {
  const graph = WorldGraph.load(path.resolve('resources/world/paradigm.jsonl.gz'));
  // Festus as `spellDoors.test.ts` has him.
  const festus: Traveller = {
    level: 61,
    keys: [],
    packKnown: true,
    pickSkill: 0,
    strength: 170,
    counters: { sums: { 134: 9 }, complete: true }
  };
  const parts: StepOutParts = {
    world: graph,
    leg: (from, to) => graph.route(from, to, festus)
  };

  it("steps out of the floating key's room through its one plain door", () => {
    // 12/2005's other three doors are picklock doors; east is a plain door both ways.
    expect(stepOutOf(parts, '12/2005', 'floating key')).toEqual({
      id: '12/2032',
      name: 'Great Pyramid',
      way: 'e'
    });
  });

  it('steps out of nowhere for a monster that is not the room resident', () => {
    expect(stepOutOf(parts, '12/2005', 'zombie')).toBeNull();
    expect(stepOutOf(parts, '12/2004', 'floating key')).toBeNull();
  });

  it('steps out of nowhere a lap cannot walk out of and straight back in', () => {
    const shut: StepOutParts = { world: graph, leg: () => 'no way' };
    expect(stepOutOf(shut, '12/2005', 'floating key')).toBeNull();
  });
});
