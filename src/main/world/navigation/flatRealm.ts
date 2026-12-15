/**
 * A realm's rooms numbered in id order with each room's ways out beside it,
 * for the router's priced searches: a search keeps its costs in flat arrays by
 * room number and no longer hashes a room's id per way (a search of all
 * Paradigm was 65 ms of that against 2 ms, 2026-12-11). Built once, on the
 * first search: a realm's rooms and ways are not changed after it loads.
 * See `mudengine-world` › `parts/routing.md` › *What a search costs*.
 */
import type { RoomId, WorldExit, WorldRoom } from '../../../shared/world';
import type { PortalExit } from '../RoomIndex';

/** A way into a room: the number of the room it leaves and the exit or scripted way taken. */
export interface WayIn {
  readonly from: number;
  readonly exit: WorldExit | PortalExit;
}

export interface FlatRealm {
  /** Each room's id by its number; the numbers run in id order, so comparing two compares their ids. */
  readonly ids: readonly RoomId[];
  readonly rooms: readonly WorldRoom[];
  readonly numbers: ReadonlyMap<RoomId, number>;
  /** A room's exits and then its scripted ways, as a search relaxes them. */
  readonly ways: ReadonlyArray<ReadonlyArray<WorldExit | PortalExit>>;
  /** The number of the room each of those leads to, -1 for one that leaves the realm's data. */
  readonly leads: readonly Int32Array[];
  /** The ways into each room, a draw's left out: its table room is not where it lands. */
  readonly waysIn: ReadonlyArray<readonly WayIn[]>;
  /**
   * The rooms those ways leave, in one run of numbers: room `n` is entered
   * from `enteredFrom[enteredAt[n]]` up to `enteredFrom[enteredAt[n + 1]]`,
   * in `waysIn[n]`'s order. `movesTo` reads these and no way's object.
   */
  readonly enteredAt: Int32Array;
  readonly enteredFrom: Int32Array;
  /** Each draw's doors, the rooms it is stepped through from. */
  readonly doors: readonly Int32Array[];
  /** By room number, the draws (as indexes into `doors`) that may land there; undefined for most. */
  readonly landsHere: ReadonlyArray<readonly number[] | undefined>;
}

/** What `flatRealm` reads of a realm: the router's own tables and where an exit lands. */
export interface FlatSource {
  readonly roomsById: ReadonlyMap<RoomId, WorldRoom>;
  portalsFrom(id: RoomId): readonly PortalExit[];
  beyond(exit: WorldExit | PortalExit): RoomId;
  /** Each draw the router takes, by its spell, with the rooms it may land in. */
  draws(): Iterable<{ readonly spell: number; readonly rooms: readonly RoomId[] }>;
}

export function flatRealm(source: FlatSource): FlatRealm {
  const ids = [...source.roomsById.keys()].sort();
  const numbers = new Map(ids.map((id, number) => [id, number]));
  const rooms = ids.map((id) => source.roomsById.get(id)!);
  const ways = rooms.map((room, number) => {
    const scripted = source.portalsFrom(ids[number]!);
    return scripted.length > 0 ? [...room.exits, ...scripted] : room.exits;
  });
  const leads = ways.map((list) =>
    Int32Array.from(list, (way) => numbers.get(source.beyond(way)) ?? -1)
  );
  const drawOf = new Map<number, number>();
  const doorsOf: number[][] = [];
  const landsHere: Array<number[] | undefined> = new Array<number[] | undefined>(rooms.length);
  for (const draw of source.draws()) {
    drawOf.set(draw.spell, doorsOf.length);
    for (const id of draw.rooms) (landsHere[numbers.get(id)!] ??= []).push(doorsOf.length);
    doorsOf.push([]);
  }
  const waysIn: WayIn[][] = rooms.map(() => []);
  // In the realm's own order, so a sweep back relaxes the ways into a room in
  // the order the file lists them.
  for (const id of source.roomsById.keys()) {
    const from = numbers.get(id)!;
    ways[from]!.forEach((exit, way) => {
      if (exit.requirement?.spellEffect === 'scatters') {
        // A door of its spell's draw whichever kind of way it is, as a search takes it.
        const draw = drawOf.get(exit.requirement.landing?.spell ?? -1);
        if (draw !== undefined) doorsOf[draw]!.push(from);
        if (exit.direction !== 'portal') return;
      }
      const to = leads[from]![way]!;
      if (to !== -1) waysIn[to]!.push({ from, exit });
    });
  }
  const doors = doorsOf.map((list) => Int32Array.from(list));
  const enteredAt = new Int32Array(rooms.length + 1);
  waysIn.forEach((list, room) => (enteredAt[room + 1] = enteredAt[room]! + list.length));
  const enteredFrom = new Int32Array(enteredAt[rooms.length]!);
  waysIn.forEach((list, room) =>
    list.forEach((way, index) => (enteredFrom[enteredAt[room]! + index] = way.from))
  );
  return { ids, rooms, numbers, ways, leads, waysIn, enteredAt, enteredFrom, doors, landsHere };
}

/**
 * The fewest moves from every room to `goal` with every gate open, -1 from a
 * room no way joins to it. A draw's door is one move from the nearest room the
 * draw may land in: stepping through costs a move and lands no nearer than
 * that. No step of any search costs less than a move, so this is the least
 * any way on from that room can cost: the searches' heuristic. It sweeps the
 * whole realm for each goal, and one read of the route panel asks it of some
 * sixty goals, so it reads the ways in as plain numbers (`enteredFrom`).
 */
export function movesTo(realm: FlatRealm, goal: number): Int32Array {
  const { enteredAt, enteredFrom, landsHere } = realm;
  const moves = new Int32Array(realm.ids.length).fill(-1);
  const queue = new Int32Array(realm.ids.length);
  const drawn = new Uint8Array(realm.doors.length);
  let head = 0;
  let tail = 0;
  moves[goal] = 0;
  queue[tail++] = goal;
  while (head < tail) {
    const at = queue[head++]!;
    const next = moves[at]! + 1;
    for (let way = enteredAt[at]!, end = enteredAt[at + 1]!; way < end; way += 1) {
      const from = enteredFrom[way]!;
      if (moves[from] !== -1) continue;
      moves[from] = next;
      queue[tail++] = from;
    }
    const lands = landsHere[at];
    if (lands === undefined) continue;
    // The rooms come off the queue nearest first, so this is the draw's nearest landing.
    for (const draw of lands) {
      if (drawn[draw] === 1) continue;
      drawn[draw] = 1;
      for (const door of realm.doors[draw]!) {
        if (moves[door] !== -1) continue;
        moves[door] = next;
        queue[tail++] = door;
      }
    }
  }
  return moves;
}

/**
 * `movesTo` kept for the goals asked last: one plan searches to its goal
 * several times, and a lap to each of its stops. `limit` is how many goals.
 */
export class GoalMoves {
  private readonly kept = new Map<number, Int32Array>();

  constructor(private readonly limit: () => number) {}

  to(realm: FlatRealm, goal: number): Int32Array {
    const kept = this.kept.get(goal);
    if (kept !== undefined) {
      // Asked again, so the last to be dropped.
      this.kept.delete(goal);
      this.kept.set(goal, kept);
      return kept;
    }
    const moves = movesTo(realm, goal);
    for (const oldest of this.kept.keys()) {
      if (this.kept.size < this.limit()) break;
      this.kept.delete(oldest);
    }
    this.kept.set(goal, moves);
    return moves;
  }
}
