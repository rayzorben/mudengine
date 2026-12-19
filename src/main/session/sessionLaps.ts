/**
 * Each loaded character's lap index (`world/lapIndex.ts`): the planned lap of
 * every loop on its shelf, which is the loops it holds and then the shipped
 * catalogue's, a held loop planned once as its own. The Loops window's Passes
 * through here and the hunting planner's loops both read it, so the shelf is
 * planned once a character. Each leg is the session's own lap leg, planned on
 * the route worker (`LapPlanner`).
 */
import type { CharacterState } from '../../shared/character';
import type { SessionId } from '../../shared/ipc';
import type { Loop } from '../../shared/loops';
import { NO_LOOPS_THROUGH, type LoopsThrough } from '../../shared/movement';
import { roomAddress, type RoomId } from '../../shared/world';
import type { ShelfLap } from '../world/huntLoops';
import { LapIndexCache, type LapIndex, type LapIndexAsk } from '../world/lapIndex';
import { planningLegs, type LapLegPlanner } from '../world/LapPlanner';
import type { StopPlace } from '../world/loopDraft';
import type { WorldGraph } from '../world/WorldGraph';
import type { Errands } from './Errands';

/** What of a session its laps are planned with. */
export interface LapSession {
  readonly heldLoops: readonly Loop[];
  readonly loops: { roomOf(stop: StopPlace): RoomId | null };
  readonly lap: Pick<Errands, 'lapTraveller' | 'lapLegAsk' | 'lapFight'>;
  readonly character: CharacterState;
}

export interface SessionLapsParts {
  /** Null before the client has started its route worker. */
  planner(): LapLegPlanner | null;
  session(id: SessionId): LapSession | undefined;
  world(id: SessionId): WorldGraph | undefined;
  /** The file a realm was read from, null where it has none. */
  fileOf(world: WorldGraph): string | null;
  /** The shipped catalogue's loops. */
  shipped(): readonly Loop[];
}

export class SessionLaps {
  private readonly caches = new Map<SessionId, LapIndexCache>();
  /** Each index's laps in shelf order, made once, so the same index answers with the same list. */
  private readonly shelves = new WeakMap<LapIndex, readonly ShelfLap[]>();

  constructor(private readonly parts: SessionLapsParts) {}

  /**
   * The session's lap index, planned on first ask (the shipped shelf takes
   * about 15 s) and again when its loops or what a lap's leg prices against
   * move. Null with no session, no realm, no route worker, or once forgotten.
   */
  async index(id: SessionId): Promise<LapIndex | null> {
    const asked = this.asked(id);
    return asked === null ? null : asked.cache.index(asked.ask);
  }

  /**
   * The loops whose lap walks the room the character stands in
   * (`loop:through`). With `mapFirst`, answered for the room asked from once
   * the loops with a stop on its map are planned, the rest planning on behind
   * it (`left`); else once every lap is planned, for the room it stands in
   * then, since the build takes seconds and the character may have moved on.
   */
  async through(id: SessionId, mapFirst: boolean): Promise<LoopsThrough> {
    const roomNow = (): RoomId | null => {
      const session = this.parts.session(id);
      return session === undefined ? null : roomAddress(session.character.room);
    };
    const asked = this.asked(id);
    if (asked === null) return NO_LOOPS_THROUGH;
    if (mapFirst) {
      const from = roomNow();
      const soFar = from === null ? null : await asked.cache.near(asked.ask, from);
      if (soFar === null) return NO_LOOPS_THROUGH;
      return { names: [...soFar.names], unresolved: [...soFar.unresolved], left: soFar.left };
    }
    const index = await asked.cache.index(asked.ask);
    const here = roomNow();
    if (index === null || here === null) return NO_LOOPS_THROUGH;
    return { names: [...index.through(here)], unresolved: [...index.unresolved], left: 0 };
  }

  /** The session's cache and what its index is planned over; null where `index` is. */
  private asked(id: SessionId): { cache: LapIndexCache; ask: LapIndexAsk } | null {
    const session = this.parts.session(id);
    const world = this.parts.world(id);
    const planner = this.parts.planner();
    if (!session || !world || world.size === 0 || planner === null) return null;
    let cache = this.caches.get(id);
    if (cache === undefined) {
      cache = new LapIndexCache();
      this.caches.set(id, cache);
    }
    const ask: LapIndexAsk = {
      graph: world,
      loops: this.shelf(session),
      traveller: session.lap.lapTraveller(session.character),
      resolve: (stop) => session.loops.roomOf(stop),
      planLegs: planningLegs(
        planner,
        this.parts.fileOf(world),
        world,
        session.lap.lapLegAsk(session.character),
        (asked) => session.lap.lapFight(asked)
      )
    };
    return { cache, ask };
  }

  /** The shelf's loops with a planned lap, in shelf order; null where `index` is. */
  async laps(id: SessionId): Promise<readonly ShelfLap[] | null> {
    const index = await this.index(id);
    const session = this.parts.session(id);
    if (index === null || session === undefined) return null;
    let shelf = this.shelves.get(index);
    if (shelf === undefined) {
      shelf = this.shelf(session).flatMap((loop) => {
        const lap = index.laps.get(loop.name);
        return lap === undefined ? [] : [{ name: loop.name, file: loop.pathFile ?? '', lap, loop }];
      });
      this.shelves.set(index, shelf);
    }
    return shelf;
  }

  /** The file the character's realm was read from; null with no realm, or one with no file. */
  file(id: SessionId): string | null {
    const world = this.parts.world(id);
    return world === undefined ? null : this.parts.fileOf(world);
  }

  /** Stops and drops the session's index, for a tab that closed. */
  forget(id: SessionId): void {
    this.caches.get(id)?.dispose();
    this.caches.delete(id);
  }

  /** The loops the character holds, then the shipped ones it does not hold by name. */
  private shelf(session: LapSession): Loop[] {
    const held = new Set(session.heldLoops.map((loop) => loop.name.toLowerCase()));
    return [
      ...session.heldLoops,
      ...this.parts.shipped().filter((loop) => !held.has(loop.name.toLowerCase()))
    ];
  }
}
