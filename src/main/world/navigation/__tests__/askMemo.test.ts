import { describe, expect, it } from 'vitest';

import type { RoomId, WorldRoom } from '../../../../shared/world';
import { AskMemo, MoveAnswers, RoomAnswers } from '../askMemo';
import { flatRealm } from '../flatRealm';

const room = (n: number): WorldRoom => ({ map: 1, room: n, name: `room ${n}`, exits: [] });
const realm = flatRealm({
  roomsById: new Map<RoomId, WorldRoom>([
    ['1/1', room(1)],
    ['1/2', room(2)]
  ]),
  portalsFrom: () => [],
  beyond: (way) => `${way.map}/${way.room}`,
  draws: () => []
});

describe("a traveller's answers kept for one ask", () => {
  it('asks about a room once, and keeps a null as an answer', () => {
    const asked: string[] = [];
    const danger = (at: WorldRoom): number | null => {
      asked.push(at.name);
      return at.room === 1 ? null : 0.25;
    };
    const answers = new RoomAnswers(danger, realm);
    expect([answers.at(0), answers.at(0), answers.at(1), answers.at(1)]).toEqual([
      null,
      null,
      0.25,
      0.25
    ]);
    expect(asked).toEqual(['room 1', 'room 2']);
  });

  it('asks about a room once for each room it is entered from', () => {
    const asked: string[] = [];
    const run = (at: WorldRoom, from: RoomId): number | null => {
      asked.push(`${from} to ${at.name}`);
      return from === '1/2' ? null : 0.5;
    };
    const answers = new MoveAnswers(run, realm);
    expect([answers.at(0, '1/2'), answers.at(0, '1/2'), answers.at(0, '9/9')]).toEqual([
      null,
      null,
      0.5
    ]);
    expect(asked).toEqual(['1/2 to room 1', '9/9 to room 1']);
  });

  it('shares one function answers between searches, and keeps two functions apart', () => {
    const memo = new AskMemo();
    let calls = 0;
    const first = (): number => (calls += 1);
    const second = (): number => (calls += 10);
    expect(memo.ofRoom(first, realm)).toBe(memo.ofRoom(first, realm));
    expect(memo.ofRoom(first, realm).at(0)).toBe(1);
    expect(memo.ofRoom(second, realm).at(0)).toBe(11);
    expect(memo.ofRoom(first, realm).at(0)).toBe(1);
    expect(memo.ofMove(first, realm)).toBe(memo.ofMove(first, realm));
    expect(calls).toBe(11);
  });
});
