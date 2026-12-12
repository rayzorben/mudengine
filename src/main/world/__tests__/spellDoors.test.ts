import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { tuning } from '../../app/tuning';
import { leg } from '../navigation/plan';
import { planRealmOf } from '../navigation/realm';
import { doorsOpenedBy, markSpellDoors } from '../navigation/spellDoors';
import { readLines } from '../navigation/textblock';
import { movesOf, type Traveller } from '../Router';
import { WorldGraph } from '../WorldGraph';
import { worldOf } from './realmFile';
import { WINS } from './WorldGraph.harness';

/*
 * The Great Pyramid's door floor in small: spell 700 runs block 10, two rolls
 * a cast on table 11 (`mdb/pmud.zip` blocks 2528 and 2529 roll ten times
 * over 53 doors).
 */
const BLOCKS: Record<number, string> = {
  10: 'message 2083:random 11:random 11',
  11: '50:remoteaction 2 0 0 2\n60:remoteaction 3 0 0 1\n100:addexp 0',
  // A line behind a condition, and a table one line of which is.
  20: 'checkitem 5:remoteaction 2 0 0 2',
  21: 'random 22',
  22: '50:minlevel 10:remoteaction 2 0 0 2\n100:remoteaction 3 0 0 1'
};
const SPELLS: Record<number, { abilities: Array<[number, number]> }> = {
  700: { abilities: [[148, 10]] },
  701: { abilities: [[148, 20]] },
  702: { abilities: [[148, 21]] }
};
const realm = {
  blocks: new Map(
    Object.entries(BLOCKS).map(([id, action]) => [
      Number(id),
      { lines: readLines(action), linkTo: null }
    ])
  ),
  spell: (id: number) => SPELLS[id]
};

const LOCKED = 'Door [1000 picklocks/strength]';

describe("the doors a room's own spell opens (format 92)", () => {
  it('reads each door at the share of casts that open it', () => {
    const doors = doorsOpenedBy(700, realm);
    expect(doors).toHaveLength(2);
    expect(doors.find((door) => door.room === 2)).toMatchObject({ exit: 'e' });
    expect(doors.find((door) => door.room === 2)?.chance).toBeCloseTo(0.75);
    expect(doors.find((door) => door.room === 3)).toMatchObject({ exit: 's' });
    expect(doors.find((door) => door.room === 3)?.chance).toBeCloseTo(0.19);
  });

  it('reads a line behind a condition as opening nothing', () => {
    expect(doorsOpenedBy(701, realm)).toEqual([]);
    expect(doorsOpenedBy(702, realm)).toEqual([{ room: 3, exit: 's', chance: 0.5 }]);
    expect(doorsOpenedBy(999, realm)).toEqual([]);
  });

  it('marks both sides, where the room casts the spell and the exit is a door', () => {
    const rooms = [
      { m: 1, r: 1, sp: 700, x: { e: { m: 1, r: 2, i: LOCKED } } },
      {
        m: 1,
        r: 2,
        sp: 700,
        x: { w: { m: 1, r: 1, i: LOCKED }, e: { m: 1, r: 4, i: LOCKED } }
      },
      // The script's room 3 on this map: its south exit is no door.
      { m: 1, r: 3, sp: 700, x: { s: { m: 1, r: 4 } } },
      // The far side of room 2's door stands outside the spell.
      { m: 1, r: 4, x: { w: { m: 1, r: 2, i: LOCKED }, n: { m: 1, r: 3 } } },
      // Another map's room 2, where nothing casts the spell.
      { m: 2, r: 2, x: { e: { m: 2, r: 4, i: LOCKED } } },
      { m: 2, r: 4, x: { w: { m: 2, r: 2, i: LOCKED } } }
    ];
    markSpellDoors(rooms, realm);
    const [first, second, third, outside, other] = rooms;
    expect(second!.x.e).toMatchObject({ o: 0.75 });
    expect(second!.x.w).not.toHaveProperty('o');
    expect(first!.x.e).not.toHaveProperty('o');
    expect(third!.x.s).not.toHaveProperty('o');
    expect(outside!.x.w).not.toHaveProperty('o');
    expect(other!.x.e).not.toHaveProperty('o');
  });
});

describe('a walk across doors the room opens', () => {
  /*
   * 1/1 east to 1/2 by a locked door the spell opens on a third of its ticks,
   * or round by 1/3 to 1/6, seven plain steps; 1/2 south to 1/7 by a locked
   * door nothing opens.
   */
  const world = (share: number | undefined) =>
    worldOf([
      {
        m: 1,
        r: 1,
        n: 'Hall',
        sp: 700,
        x: {
          e: { m: 1, r: 2, i: LOCKED, ...(share === undefined ? {} : { o: share }) },
          n: { m: 1, r: 3 }
        }
      },
      { m: 1, r: 2, n: 'Vault', sp: 700, x: { s: { m: 1, r: 7, i: LOCKED } } },
      { m: 1, r: 3, n: 'Passage', x: { e: { m: 1, r: 4 } } },
      { m: 1, r: 4, n: 'Passage', x: { e: { m: 1, r: 5 } } },
      { m: 1, r: 5, n: 'Passage', x: { e: { m: 1, r: 8 } } },
      { m: 1, r: 8, n: 'Passage', x: { e: { m: 1, r: 9 } } },
      { m: 1, r: 9, n: 'Passage', x: { s: { m: 1, r: 6 } } },
      { m: 1, r: 6, n: 'Passage', x: { w: { m: 1, r: 2 } } },
      { m: 1, r: 7, n: 'Crypt', x: {} }
    ]);
  const weak: Traveller = { strength: 170, pickSkill: 0, packKnown: true, keys: [] };

  it('prices the wait for a door the character cannot force, and no wall', () => {
    const route = world(0.335).route('1/1', '1/2', weak);
    expect(route.steps.map((step) => step.command)).toEqual(['e']);
    expect(route.walls).toBeUndefined();
    const { passageTickMs } = tuning().walk;
    // Three ticks expected, as the moves they would have walked, and the step.
    expect(route.cost).toBeCloseTo(1 + (3 * passageTickMs) / tuning().world.walkedStepMs);
    expect(route.steps[0]?.requirement?.spellOpens).toEqual({ chance: 0.335 });
  });

  it('walks round where the wait is longer than the way round', () => {
    const route = world(0.05).route('1/1', '1/2', weak);
    expect(route.steps.map((step) => step.command)).toEqual(['n', 'e', 'e', 'e', 'e', 's', 'w']);
  });

  it('costs a character who can force it nothing past the step', () => {
    const route = world(0.335).route('1/1', '1/2', { ...weak, strength: 1000 });
    expect(route.cost).toBe(1);
  });

  it('leaves a door nothing opens the wall it was', () => {
    expect(world(undefined).route('1/1', '1/2', weak).steps).toHaveLength(7);
    const walled = world(0.335).route('1/1', '1/7', weak);
    expect(walled.cost).toBeGreaterThanOrEqual(tuning().world.wallCost);
    expect(walled.walls).toMatchObject([{ kind: 'door', at: '1/2' }]);
  });

  it('counts the wait in the fewest moves, and a door nothing opens as no way', () => {
    const counting = { ...weak, countsMoves: true };
    const short = world(0.335).route('1/1', '1/2', counting);
    expect(short.steps).toHaveLength(1);
    expect(movesOf(short.steps)).toBeCloseTo(
      1 + (3 * tuning().walk.passageTickMs) / tuning().world.walkedStepMs
    );
    // Twenty ticks at the door are more moves than the seven steps round.
    expect(world(0.05).route('1/1', '1/2', counting).steps).toHaveLength(7);
    expect(world(0.335).route('1/1', '1/7', counting).blocked).toBe(true);
  });
});

/*
 * Festus, 2026-12-11: a walk to the room above the sphinx (12/2052) was
 * planned east, east, south through 12/2004's south door, which nothing
 * opens. The floor's one way to the sphinx is the golden lion key's door
 * (12/2034 west), and the floating key in 12/2005 drops the key.
 */
describe("the Great Pyramid's door floor, as shipped", () => {
  const graph = WorldGraph.load(path.resolve('resources/world/paradigm.jsonl.gz'));
  const festus: Traveller = {
    level: 61,
    keys: [],
    packKnown: true,
    pickSkill: 0,
    strength: 170,
    counters: { sums: { 134: 9 }, complete: true }
  };
  const commands = (steps: ReadonlyArray<{ command?: string }>): string =>
    steps.map((step) => step.command).join(' ');

  it('walks the doors the floor opens to the key door, with the key', () => {
    const route = graph.route('12/2002', '12/2052', { ...festus, keys: [1175] });
    expect(route.walls).toBeUndefined();
    expect(commands(route.steps)).toBe('e e n w w n n e e e e s e s s w s w w s e u');
    // 12/2004 north, 12/2017 east, 12/2019 east and 12/2032 south are the floor's to open.
    const waited = route.steps.filter((step) => step.requirement?.spellOpens !== undefined);
    expect(waited.map((step) => step.from)).toEqual(
      expect.arrayContaining(['12/2004', '12/2017', '12/2019', '12/2032'])
    );
  });

  it('fetches the golden lion key from the floating key on the way', () => {
    const walk = leg(planRealmOf(graph), WINS, '12/2002', '12/2052', festus);
    expect(walk.blocked).toBe(true);
    const keyed = walk.unlocks!;
    expect(keyed.walls).toBeUndefined();
    expect(keyed.needs?.map((item) => item.name)).toEqual(['golden lion key']);
    expect(keyed.fetches).toMatchObject([{ how: 'kill', monster: 'floating key', after: 17 }]);
    expect(commands(keyed.steps)).toBe('e e n w w n n e e e e s e s s w w e s w w s e u');
  });
});
