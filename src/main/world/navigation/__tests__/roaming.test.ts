import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Traveller } from '../../Router';
import { WorldGraph } from '../../WorldGraph';
import { roamedFrom, type RoamingParts } from '../roaming';

/*
 * Soul and Yang, 2026-12-28 and 29: the werewolf of Dark Chamber (7/19) was
 * killed at 7/14 and 7/15, and the slave-master of the Throne Room (7/11) in
 * the Strange Bedroom (7/13), behind a door.
 */
describe('the rooms a resident can have walked off to, as shipped', () => {
  const graph = WorldGraph.load(path.resolve('resources/world/paradigm.jsonl.gz'));
  const yang: Traveller = { level: 60, keys: [], packKnown: true, pickSkill: 0, strength: 115 };
  const parts: RoamingParts = {
    world: graph,
    traveller: yang,
    risky: () => false,
    leg: (from, to) => graph.route(from, to, yang)
  };
  const rooms = (room: string, mob: string): string[] =>
    roamedFrom(parts, room, mob).map(({ id }) => id);

  it('reaches both rooms the werewolf was killed in, and no other map', () => {
    expect(rooms('7/19', 'werewolf').sort()).toEqual(['7/14', '7/15', '7/16', '7/17', '7/18']);
  });

  it("goes through the slave-master's doors and past no hidden exit", () => {
    const near = rooms('7/11', 'slave-master');
    expect(near).toContain('7/13');
    expect(near).not.toContain('7/1363');
  });

  /* The way back to the unholy idol from 3/599 goes through the mind flayer magus's room (3/787). */
  it('walks in on no other resident between its rooms, and can always walk back', () => {
    const homes = [
      ['3/608', 'unholy idol'],
      ['1/2231', 'warrior spirit'],
      ['7/11', 'slave-master']
    ] as const;
    for (const [home, mob] of homes) {
      const lap = [home, ...rooms(home, mob), home];
      for (const [at, room] of lap.slice(1).entries()) {
        const way = graph.route(lap[at]!, room, yang);
        expect(way.blocked).toBe(false);
        const met = way.steps.filter(({ to }) => to !== home && graph.byId(to)?.npcId);
        expect(met).toEqual([]);
      }
    }
    expect(rooms('3/608', 'unholy idol').length).toBeGreaterThan(0);
  });

  it('leaves out a room whose monsters the character may lose to', () => {
    const wary = { ...parts, risky: (room: string) => room === '7/16' };
    const near = roamedFrom(wary, '7/19', 'werewolf').map(({ id }) => id);
    expect(near.sort()).toEqual(['7/14', '7/15', '7/17', '7/18']);
  });

  it('is empty for a resident that stays put and for a monster that lives elsewhere', () => {
    expect(rooms('12/2005', 'floating key')).toEqual([]);
    expect(rooms('7/19', 'slave-master')).toEqual([]);
  });
});
