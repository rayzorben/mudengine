import { describe, expect, it } from 'vitest';

import type { BuiltHunt, BuiltHuntLair } from '../huntIndex';
import { huntDataOf, huntLoopsOf, NO_HUNT_EXTRA } from '../huntLoops';
import { residentLair, seenLair } from '../huntOneRoom';

const lair = (g: string, rs: string[], delay: number): BuiltHuntLair => ({
  g,
  name: g,
  mobs: [7],
  n: rs.length,
  delay,
  walk: 2,
  maxes: [[2, rs.length]],
  delays: [
    [delay - 1, 1],
    [delay + 1, rs.length - 1]
  ],
  rs,
  names: [g],
  near: []
});

/** One lair place of three rooms, and the monster room 1/2 places itself. */
const TABLES: BuiltHunt = {
  rules: 'gmud',
  classes: [],
  races: [],
  items: [],
  monsters: [],
  spells: {},
  lairs: [
    lair('1-1-3', ['1/1', '1/2', '1/3'], 5),
    residentLair({ map: 1, room: 2, name: 'Cellar' }, 9, 2)
  ]
};

describe("the simulator's data with what a session learned", () => {
  it('is the tables with their loops where a session has learned nothing', () => {
    const data = huntDataOf(TABLES, [], NO_HUNT_EXTRA);
    expect(data.lairs.map((one) => one.g)).toEqual(['1-1-3', 'npc-1-2']);
    expect(data.lairs[1]).toMatchObject({ via: 'resident', delay: 120, delays: [[120, 1]], lw: 0 });
  });

  it('puts a room timed refilling after the tables rows, as one room of the monsters seen', () => {
    const arena = seenLair({ map: 4, room: 44, name: 'Newhaven Arena' }, [3, 5], 1.5);
    const data = huntDataOf(TABLES, [], { lairs: [arena], delays: {} });
    expect(data.lairs.map((one) => one.g)).toEqual(['1-1-3', 'npc-1-2', 'seen-4-44']);
    expect(data.lairs[2]).toEqual({
      g: 'seen-4-44',
      via: 'seen',
      name: 'Newhaven Arena',
      names: ['Newhaven Arena'],
      mobs: [3, 5],
      n: 1,
      delay: 1.5,
      walk: 0,
      lw: 0,
      maxes: [[1, 1]],
      delays: [[1.5, 1]],
      rs: ['4/44'],
      near: []
    });
  });

  it('prices a row on the refill a session timed, every room of it on that clock', () => {
    const arena = seenLair({ map: 4, room: 44, name: 'Newhaven Arena' }, [3], 1.5);
    const data = huntDataOf(TABLES, [], {
      lairs: [arena],
      delays: { '1-1-3': 3.25, 'seen-4-44': 0.75 }
    });
    expect(data.lairs[0]).toMatchObject({ delay: 3.25, delays: [[3.25, 3]] });
    // Positive control: a row no refill was timed for keeps what the database states.
    expect(data.lairs[1]).toMatchObject({ delay: 120, delays: [[120, 1]] });
    expect(data.lairs[2]).toMatchObject({ delay: 0.75, delays: [[0.75, 1]] });
  });

  it("counts a lap's lair rooms by lair place, never by the monster a room places", () => {
    const loops = huntLoopsOf(TABLES, [
      {
        name: 'Ring',
        file: '',
        lap: { rooms: ['1/1', '1/2', '9/9'], steps: 8 },
        loop: { name: 'Ring', stops: [] }
      }
    ]);
    expect(loops).toEqual([{ name: 'Ring', file: '', steps: 8, groups: { '1-1-3': 2 } }]);
    expect(huntDataOf(TABLES, loops, NO_HUNT_EXTRA).lairs.map((one) => one.lw)).toEqual([4, 0]);
  });
});
