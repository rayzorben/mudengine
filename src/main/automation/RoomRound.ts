/**
 * A walk that stands in each of a list of rooms once, in the order given
 * (`roomRound`), for a trip that does something in each: `MobFinder` looks
 * for its monster, `ShopCatalog` types `list`. One walk per room; where the
 * way to the next room passes one still to visit, the walk stops there
 * first. A leg a fight or a hold ended short is planned again once, then the
 * room is passed over. The trip says what became of each room.
 */
import type { RoomId, Route } from '../../shared/world';

export interface RoundLegs {
  /** Where the character stands, or null while unplaced. */
  here(): RoomId | null;
  /** A route to the room from here, or the reason there is none. */
  routeTo(room: RoomId): Route | string;
  /** Hands the route to the walker as a leg. Returns its refusal, or null. */
  walk(route: Route): string | null;
}

/** What the round did next: a walk started, the room stood in, a room passed over, or none left. */
export type RoundStep =
  | { kind: 'walking'; room: RoomId }
  | { kind: 'here'; room: RoomId }
  | { kind: 'missed'; room: RoomId; why: string | null }
  | { kind: 'over' };

/** What the end of a walk meant: the room reached, the leg to plan again, or the room passed over. */
export type RoundArrival =
  | { kind: 'here'; room: RoomId }
  | { kind: 'again' }
  | { kind: 'missed'; room: RoomId; why: string | null };

export class RoomRound {
  /** The rooms visited, and those passed over. */
  readonly done = new Set<RoomId>();
  /** Between rooms: the next walk starts when nothing holds the character. */
  between = false;
  /** The room the walk under way is for; null between walks. */
  private target: RoomId | null = null;
  /** The rooms whose walk ended short once, each planned again once. */
  private readonly retried = new Set<RoomId>();
  private inARow = 0;

  constructor(
    readonly rooms: readonly RoomId[],
    private readonly legs: RoundLegs
  ) {}

  get walking(): boolean {
    return this.target !== null;
  }

  /** The next room not yet done: stood in already, a walk started toward it, or passed over. */
  step(): RoundStep {
    const room = this.rooms.find((each) => !this.done.has(each));
    if (room === undefined) return { kind: 'over' };
    if (this.legs.here() === room) return { kind: 'here', room };
    const way = this.firstOnTheWay(room);
    if (way === null) return { kind: 'missed', room, why: null };
    const refused = this.legs.walk(way.route);
    if (refused !== null) return { kind: 'missed', room: way.to, why: refused };
    this.target = way.to;
    return { kind: 'walking', room: way.to };
  }

  /** The walk under way ended; null where the round started none. */
  walkEnded(arrived: boolean, reason: string | null): RoundArrival | null {
    const room = this.target;
    if (room === null) return null;
    this.target = null;
    if (arrived && this.legs.here() === room) return { kind: 'here', room };
    // A leg a fight or a hold ended short: planned again from wherever it ended, once.
    if (this.retried.has(room)) return { kind: 'missed', room, why: reason };
    this.retried.add(room);
    return { kind: 'again' };
  }

  /** The room visited. */
  visited(room: RoomId): void {
    this.done.add(room);
    this.inARow = 0;
  }

  /** The room passed over; how many have been in a row. */
  passedOver(room: RoomId): number {
    this.done.add(room);
    this.inARow += 1;
    return this.inARow;
  }

  /** The way to the room, or to one still to visit that it passes first; null with no way. */
  private firstOnTheWay(room: RoomId): { to: RoomId; route: Route } | null {
    const route = this.legs.routeTo(room);
    if (typeof route === 'string' || route.blocked) return null;
    const rooms = new Set(this.rooms);
    const first = route.steps.find((step) => rooms.has(step.to) && !this.done.has(step.to))?.to;
    if (first === undefined || first === room) return { to: room, route };
    const nearer = this.legs.routeTo(first);
    return typeof nearer === 'string' || nearer.blocked
      ? { to: room, route }
      : { to: first, route: nearer };
  }
}
