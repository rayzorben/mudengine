/**
 * A loop's stop options by room (issue 11, 2026-12-12), resolved once per
 * loop the way `LoopRunner.stopRooms` is: which rooms the loop's legs go
 * round (`avoid`), which rooms it never rests in (`rest: never`) and which it
 * opens no fight in (`attack: false`). Owned by the runner; the session asks
 * it through the runner. A room the realm cannot settle is left out: an option
 * on a room nobody can find holds nothing, and its leg is said refused as any
 * other unplaced stop is.
 */
import { splitStop, type Loop } from '../../shared/loops';
import type { RoomId } from '../../shared/world';

type RoomOf = (stop: ReturnType<typeof splitStop>) => RoomId | null;

const NONE: ReadonlySet<RoomId> = new Set();

export class StopOptions {
  private avoidedRooms: ReadonlySet<RoomId> = NONE;
  private restless = new Map<RoomId, string>();
  private peaceful = new Map<RoomId, string>();

  /** Read a loop's options, or forget them with null. */
  load(loop: Loop | null, roomOf: RoomOf): void {
    this.restless = new Map();
    this.peaceful = new Map();
    this.avoidedRooms = NONE;
    if (loop === null) return;
    for (const stop of loop.stops) {
      const named = splitStop(stop);
      const room = stop.rest === 'never' || stop.attack === false ? roomOf(named) : null;
      if (room === null) continue;
      if (stop.rest === 'never') this.restless.set(room, named.name);
      if (stop.attack === false) this.peaceful.set(room, named.name);
    }
    const avoided = (loop.avoid ?? [])
      .map((room) => roomOf(splitStop({ room })))
      .filter((room): room is RoomId => room !== null);
    if (avoided.length > 0) this.avoidedRooms = new Set(avoided);
  }

  /** The rooms the legs go round where another way exists. */
  get avoided(): ReadonlySet<RoomId> {
    return this.avoidedRooms;
  }

  /** The stop's name where the loop never rests in this room, else null. */
  restRefusedAt(room: RoomId | null): string | null {
    return room === null ? null : (this.restless.get(room) ?? null);
  }

  /** The stop's name where the loop opens no fight in this room, else null. */
  noAttackAt(room: RoomId | null): string | null {
    return room === null ? null : (this.peaceful.get(room) ?? null);
  }
}
