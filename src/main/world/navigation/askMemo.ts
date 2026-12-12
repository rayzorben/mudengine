/**
 * What a traveller's own functions answered during one ask of the router.
 *
 * One plan runs several searches and sweeps, each over a traveller spread from
 * the one handed in, so each carries the same `runDeath`, `danger`, `hazard`
 * and `sought` functions and asks them about the same rooms: 648,525 prices
 * over 134,959 ways for one route read across Paradigm (2026-12-11). An ask is
 * synchronous, so nothing those functions read can change before it ends, and
 * an answer is kept by the function and the room's number (`flatRealm.ts`)
 * until then. Nothing is kept past the ask: `Router.asking` drops the memo as
 * it returns, and a search outside any ask keeps its answers for itself.
 */
import type { RoomId, WorldRoom } from '../../../shared/world';
import type { FlatRealm } from './flatRealm';

/** A traveller's function over a room, answered once a room. */
export class RoomAnswers<T> {
  private readonly asked: Uint8Array;
  private readonly answers: T[];

  constructor(
    private readonly ask: (room: WorldRoom) => T,
    private readonly realm: FlatRealm
  ) {
    this.asked = new Uint8Array(realm.rooms.length);
    this.answers = new Array<T>(realm.rooms.length);
  }

  at(room: number): T {
    if (this.asked[room] === 1) return this.answers[room]!;
    const answer = this.ask(this.realm.rooms[room]!);
    this.asked[room] = 1;
    this.answers[room] = answer;
    return answer;
  }
}

/** A traveller's function over a room entered from another, answered once a pair. */
export class MoveAnswers<T> {
  private readonly answers: Array<Map<RoomId, T> | undefined>;

  constructor(
    private readonly ask: (room: WorldRoom, from: RoomId) => T,
    private readonly realm: FlatRealm
  ) {
    this.answers = new Array<Map<RoomId, T> | undefined>(realm.rooms.length);
  }

  at(room: number, from: RoomId): T {
    let entered = this.answers[room];
    if (entered === undefined) {
      entered = new Map();
      this.answers[room] = entered;
    } else if (entered.has(from)) return entered.get(from)!;
    const answer = this.ask(this.realm.rooms[room]!, from);
    entered.set(from, answer);
    return answer;
  }
}

/** Each function's answers, shared by every search of one ask. */
export class AskMemo {
  private readonly rooms = new Map<object, RoomAnswers<unknown>>();
  private readonly moves = new Map<object, MoveAnswers<unknown>>();

  ofRoom<T>(ask: (room: WorldRoom) => T, realm: FlatRealm): RoomAnswers<T> {
    let answers = this.rooms.get(ask) as RoomAnswers<T> | undefined;
    if (answers === undefined) {
      answers = new RoomAnswers(ask, realm);
      this.rooms.set(ask, answers as RoomAnswers<unknown>);
    }
    return answers;
  }

  ofMove<T>(ask: (room: WorldRoom, from: RoomId) => T, realm: FlatRealm): MoveAnswers<T> {
    let answers = this.moves.get(ask) as MoveAnswers<T> | undefined;
    if (answers === undefined) {
      answers = new MoveAnswers(ask, realm);
      this.moves.set(ask, answers as MoveAnswers<unknown>);
    }
    return answers;
  }
}
