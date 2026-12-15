import { describe, expect, it } from 'vitest';

import { roomId, type RoomId, type WorldExit, type WorldRoom } from '../../../../shared/world';
import type { PortalExit } from '../../RoomIndex';
import { flatRealm, GoalMoves, movesTo, type FlatSource } from '../flatRealm';

/*
 * A row 1/1 → 1/2 → 1/3 → 1/10, listed out of id order, with an exit out of
 * 1/1 into a room the data lacks (1/9), a portal out of 1/2 into 2/1, and a
 * draw in 2/1 that may land in 1/3 or 1/10. 3/1 leads nowhere and nothing
 * leads to it.
 */
const exit = (to: number): WorldExit => ({ direction: 'e', map: 1, room: to, requirement: null });
const room = (n: number, exits: WorldExit[]): WorldRoom => ({ map: 1, room: n, name: '', exits });
const draw: WorldExit = {
  direction: 'd',
  map: 1,
  room: 3,
  requirement: {
    kind: 'text',
    raw: 'go mist',
    spellEffect: 'scatters',
    landing: { spell: 77, name: 'mist', map: 1, low: 3, high: 10 }
  }
};
const portal: PortalExit = {
  direction: 'portal',
  map: 2,
  room: 1,
  requirement: { kind: 'text', raw: 'go hole' }
};
const rooms = new Map<RoomId, WorldRoom>([
  ['1/3', room(3, [exit(10)])],
  ['1/10', room(10, [])],
  ['1/1', room(1, [exit(2), exit(9)])],
  ['1/2', room(2, [exit(3)])],
  ['2/1', { map: 2, room: 1, name: '', exits: [draw] }],
  ['3/1', { map: 3, room: 1, name: '', exits: [] }]
]);
const source: FlatSource = {
  roomsById: rooms,
  portalsFrom: (id) => (id === '1/2' ? [portal] : []),
  beyond: (way) => roomId(way.map, way.room),
  draws: () => [{ spell: 77, rooms: ['1/3', '1/10'] }]
};

describe('a realm numbered for the priced searches', () => {
  const realm = flatRealm(source);
  const number = (id: RoomId): number => realm.numbers.get(id)!;

  it('numbers the rooms in id order, so two numbers compare as their ids do', () => {
    expect(realm.ids).toEqual([...rooms.keys()].sort());
    expect(realm.ids.map((id) => number(id))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(realm.rooms[number('1/10')]).toBe(rooms.get('1/10'));
  });

  it('lists a room exits and then its scripted ways, each with the room it leads to', () => {
    const two = number('1/2');
    expect(realm.ways[two]).toEqual([exit(3), portal]);
    expect([...realm.leads[two]!]).toEqual([number('1/3'), number('2/1')]);
    // An exit into a room the data lacks leads nowhere.
    expect([...realm.leads[number('1/1')]!]).toEqual([number('1/2'), -1]);
  });

  it('lists the ways into a room, a draw left out and its door kept', () => {
    expect(realm.waysIn[number('2/1')]).toEqual([{ from: number('1/2'), exit: portal }]);
    expect(realm.waysIn[number('1/3')]).toEqual([{ from: number('1/2'), exit: exit(3) }]);
    expect(realm.doors.map((doors) => [...doors])).toEqual([[number('2/1')]]);
    expect(realm.landsHere[number('1/10')]).toEqual([0]);
    expect(realm.landsHere[number('1/1')]).toBeUndefined();
  });

  /* `movesTo` sweeps a whole realm for each goal, off these numbers and no way's object. */
  it('lists the rooms each room is entered from as one run of numbers, in the same order', () => {
    const entered = realm.ids.map((_, room) => [
      ...realm.enteredFrom.subarray(realm.enteredAt[room], realm.enteredAt[room + 1])
    ]);
    expect(entered).toEqual(realm.waysIn.map((ways) => ways.map((way) => way.from)));
    // Some room is entered, or the comparison above compared nothing.
    expect(realm.enteredFrom.length).toBeGreaterThan(0);
    expect(realm.enteredAt).toHaveLength(realm.ids.length + 1);
  });

  it('counts the fewest moves to a goal from every room, gates open', () => {
    const moves = movesTo(realm, number('1/10'));
    expect(realm.ids.map((id) => [id, moves[number(id)]])).toEqual([
      ['1/1', 3],
      ['1/10', 0],
      ['1/2', 2],
      ['1/3', 1],
      // The draw may land on the goal itself: one move.
      ['2/1', 1],
      ['3/1', -1]
    ]);
  });

  it('puts a door one move from the nearest room its draw may land in', () => {
    // To 1/3 the draw may land on it; to 1/2 nothing it lands in leads back.
    expect(movesTo(realm, number('1/3'))[number('2/1')]).toBe(1);
    expect(movesTo(realm, number('1/2'))[number('2/1')]).toBe(-1);
  });

  it("keeps a goal's table while it is among the last asked", () => {
    const kept = new GoalMoves(() => 2);
    const first = kept.to(realm, number('1/10'));
    expect(kept.to(realm, number('1/10'))).toBe(first);
    kept.to(realm, number('1/3'));
    // Asked again, so 1/3 is the one dropped for a third goal.
    expect(kept.to(realm, number('1/10'))).toBe(first);
    kept.to(realm, number('1/2'));
    expect(kept.to(realm, number('1/10'))).toBe(first);
    kept.to(realm, number('1/3'));
    kept.to(realm, number('1/2'));
    expect(kept.to(realm, number('1/10'))).not.toBe(first);
    expect([...kept.to(realm, number('1/10'))]).toEqual([...first]);
  });
});
