/**
 * Which loops' laps walk through a room, for the Loops modal's Passes
 * through here (todo 20261020-1303-01). A loop is kept as its fewest
 * waypoints, so a room between two stops is in no stop list; only the planned
 * lap knows it. Each loop's legs are planned by the `planLegs` the caller
 * gives, which main makes the session's own lap leg on the route worker
 * (`LapPlanner`), so the rooms are the ones the running lap walks, fights
 * weighed as the lap weighs them. The shipped shelf is 3,447 legs (14.8 s on
 * Paradigm, 2026-10-20). A room's ask goes first with its map's loops (`near`),
 * 6-20% of those legs (2026-12-19).
 */
import type { Loop } from '../../shared/loops';
import { mapOf, type RoomId } from '../../shared/world';
import { lapLegs, travellerFingerprint, type StopPlace } from './loopDraft';
import type { Traveller, WorldGraph } from './WorldGraph';

export interface LapIndex {
  /** The names of the loops whose lap walks through `room`, stops included. */
  through(room: RoomId): readonly string[];
  /** Loops with a stop the realm cannot settle, left out. */
  unresolved: readonly string[];
  /** Each planned loop's lap, by the loop's name. */
  laps: ReadonlyMap<string, Lap>;
}

/** One lap of a loop as planned: every room it walks, once each, and the steps it takes. */
export interface Lap {
  rooms: readonly RoomId[];
  steps: number;
}

/** A room's answer while the build may still run: the loops planned so far that walk it. */
export interface LapsSoFar {
  names: readonly string[];
  unresolved: readonly string[];
  /** Loops not planned yet, none of them with a stop on the room's map. */
  left: number;
}

/** Each leg's rooms, every step's both ends; none for a leg with no way. */
export type PlanLegs = (legs: ReadonlyArray<readonly [RoomId, RoomId]>) => Promise<RoomId[][]>;

/** A loop waiting to be planned, with the maps its stops are on. */
interface Waiting {
  name: string;
  legs: ReadonlyArray<readonly [RoomId, RoomId]>;
  maps: ReadonlySet<number | null>;
}

/**
 * One planning of every lap, a loop at a time. The order is the loops'
 * own until a room's ask moves the loops with a stop on its map to the
 * front, so that room's answer waits only on them.
 */
class LapBuild {
  readonly unresolved: string[] = [];
  /** Null when cancelled between two loops. */
  readonly done: Promise<LapIndex | null>;
  private readonly byRoom = new Map<RoomId, string[]>();
  private readonly laps = new Map<string, Lap>();
  private queue: Waiting[] = [];
  private planning: Waiting | null = null;
  private ended = false;
  private wakes: Array<() => void> = [];

  constructor(
    loops: readonly Loop[],
    resolve: (stop: StopPlace) => RoomId | null,
    planLegs: PlanLegs,
    cancelled: () => boolean
  ) {
    for (const loop of loops) {
      const legs = lapLegs(loop, resolve);
      if (legs === null) this.unresolved.push(loop.name);
      else this.queue.push({ name: loop.name, legs, maps: new Set(legs.flat().map(mapOf)) });
    }
    this.done = this.run(planLegs, cancelled);
  }

  /**
   * `room`'s loops once every loop with a stop on its map is planned; null
   * when the build was cancelled first. A loop that only crosses the map
   * between stops elsewhere is in the answer only once the build reaches it.
   */
  async near(room: RoomId): Promise<LapsSoFar | null> {
    const map = mapOf(room);
    const onMap = (waiting: Waiting | null): boolean =>
      map !== null && waiting?.maps.has(map) === true;
    this.queue = [...this.queue.filter(onMap), ...this.queue.filter((waiting) => !onMap(waiting))];
    while (!this.ended && (onMap(this.planning) || this.queue.some(onMap))) {
      await new Promise<void>((wake) => this.wakes.push(wake));
    }
    if (this.ended && (await this.done) === null) return null;
    return {
      names: [...(this.byRoom.get(room) ?? [])],
      unresolved: this.unresolved,
      left: this.queue.length + (this.planning === null ? 0 : 1)
    };
  }

  private async run(planLegs: PlanLegs, cancelled: () => boolean): Promise<LapIndex | null> {
    try {
      // A turn first, so the ask that started the build orders it before the first loop goes out.
      await Promise.resolve();
      for (;;) {
        if (cancelled()) return null;
        const next = this.queue.shift();
        if (next === undefined) break;
        this.planning = next;
        const planned = await planLegs(next.legs);
        this.planning = null;
        if (cancelled()) return null;
        this.add(next.name, planned);
        this.wake();
      }
      const byRoom = this.byRoom;
      return {
        through: (room) => byRoom.get(room) ?? [],
        unresolved: this.unresolved,
        laps: this.laps
      };
    } finally {
      this.ended = true;
      this.planning = null;
      this.wake();
    }
  }

  private add(name: string, planned: readonly RoomId[][]): void {
    const rooms = new Set(planned.flat());
    // A leg lists both ends of every step.
    this.laps.set(name, {
      rooms: [...rooms],
      steps: planned.reduce((steps, leg) => steps + leg.length / 2, 0)
    });
    for (const room of rooms) {
      const names = this.byRoom.get(room);
      if (names === undefined) this.byRoom.set(room, [name]);
      else names.push(name);
    }
  }

  private wake(): void {
    const wakes = this.wakes;
    this.wakes = [];
    for (const wake of wakes) wake();
  }
}

/** Null when `cancelled` answers true between two loops. */
export function buildLapIndex(
  loops: readonly Loop[],
  resolve: (stop: StopPlace) => RoomId | null,
  planLegs: PlanLegs,
  cancelled: () => boolean
): Promise<LapIndex | null> {
  return new LapBuild(loops, resolve, planLegs, cancelled).done;
}

/** What one session's index is planned over. */
export interface LapIndexAsk {
  /** The realm, by identity: a realm swapped underneath is planned again. */
  graph: WorldGraph;
  loops: readonly Loop[];
  /** What the lap's leg prices against; only the parts a route depends on key the index. */
  traveller: Traveller;
  resolve: (stop: StopPlace) => RoomId | null;
  planLegs: PlanLegs;
}

interface Build {
  key: string;
  graph: WorldGraph;
  stop: { cancelled: boolean };
  build: LapBuild;
}

/**
 * One session's lap index, kept while the realm, the loops and the traveller
 * it was planned for hold, and planned again when one moves: a loop added, a
 * level gained, a switch that opens a door. The first ask waits for the
 * build; a build the next ask makes stale is cancelled, and whoever waited on
 * it is answered from the newer one. Disposed with the session, so a build
 * for a character that was unloaded stops at its next leg.
 */
export class LapIndexCache {
  private held: Build | null = null;
  private disposed = false;

  /** The whole index, once every loop is planned. */
  index(ask: LapIndexAsk): Promise<LapIndex | null> {
    return this.answered(ask, (build) => build.done);
  }

  /** `room`'s loops once the loops with a stop on its map are planned (`LapBuild.near`). */
  near(ask: LapIndexAsk, room: RoomId): Promise<LapsSoFar | null> {
    return this.answered(ask, (build) => build.near(room));
  }

  dispose(): void {
    this.disposed = true;
    if (this.held !== null) this.held.stop.cancelled = true;
    this.held = null;
  }

  /** `read` of the build for `ask`, started when none holds; a cancelled build's ask is read from the newer one. */
  private async answered<A>(
    ask: LapIndexAsk,
    read: (build: LapBuild) => Promise<A | null>
  ): Promise<A | null> {
    if (this.disposed) return null;
    const key = `${travellerFingerprint(ask.traveller)}#${loopsKey(ask.loops)}`;
    const held = this.held;
    if (held === null || held.graph !== ask.graph || held.key !== key) {
      if (held !== null) held.stop.cancelled = true;
      const stop = { cancelled: false };
      const build = new LapBuild(
        ask.loops,
        ask.resolve,
        ask.planLegs,
        () => stop.cancelled || this.disposed
      );
      this.held = { key, graph: ask.graph, stop, build };
    }
    for (;;) {
      const current = this.held;
      if (current === null) return null;
      const answer = await read(current.build);
      if (answer !== null) return answer;
      // Cancelled: by a newer ask, whose build is read next, or by dispose.
      if (this.disposed || this.held === current) return null;
    }
  }
}

/** What of a loop a lap's rooms depend on: its stops in order, and whether it bounces. */
function loopsKey(loops: readonly Loop[]): string {
  return JSON.stringify(
    loops.map((loop) => [loop.name, loop.bounce === true, loop.stops.map((stop) => stop.room)])
  );
}
