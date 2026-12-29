/**
 * `RaftDrop` for one session: where the character is going, read off the walk
 * and the lap. A follower goes where its leader does, a trip and a route
 * stopped part way have more to walk than can be read, and an escape is no
 * time to drop anything, so each of those says nothing and the raft stays.
 */
import type { CommandQueue } from '../automation/CommandQueue';
import type { LoopRunner } from '../automation/LoopRunner';
import { RaftDrop, type LapRooms, type WayAhead } from '../automation/RaftDrop';
import type { Walker } from '../automation/Walker';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { AutomationConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { splitStop, type Loop } from '../../shared/loops';
import type { Movement } from '../../shared/movement';
import type { QuestKeep } from '../../shared/questKeep';
import { roomAddress, type RoomId } from '../../shared/world';
import type { Errands } from './Errands';
import { RaftNeeds, type RaftNeedsParts } from './RaftNeeds';

/** What says where the character is going. */
export interface WayAheadParts {
  tracker: Pick<CharacterTracker, 'current'>;
  errands: Pick<Errands, 'stopRoom'>;
  walker: Pick<Walker, 'walking' | 'remaining'>;
  loops: Pick<LoopRunner, 'place' | 'lapRun'>;
  movement(): Movement;
  /** A trip, an escape or a party's wait has the character. */
  taken(): boolean;
}

export interface RaftDropWiring extends WayAheadParts, Omit<RaftNeedsParts, 'errands'> {
  tracker: Pick<CharacterTracker, 'current' | 'pendingMoves'>;
  errands: RaftNeedsParts['errands'] & WayAheadParts['errands'];
  queue: Pick<CommandQueue, 'offer' | 'cancel'>;
  quests: QuestKeep;
  config(): AutomationConfig;
  notice: NoticeSink;
}

export function raftDropFor(parts: RaftDropWiring): RaftDrop {
  const { tracker } = parts;
  return new RaftDrop({
    queue: parts.queue,
    reads: new RaftNeeds(parts),
    quests: parts.quests,
    state: () => tracker.current,
    settings: () => {
      const { enabled, drop, movement, supplies, loot } = parts.config();
      return {
        ...{ enabled, drop, sneak: movement.sneak },
        ...{ supplies: supplies.items, loot: loot.items }
      };
    },
    here: () => (tracker.pendingMoves > 0 ? null : roomAddress(tracker.current.room)),
    free: () => goesItsOwnWay(parts),
    moving: () => parts.movement().moving,
    ahead: () => wayAhead(parts),
    notice: parts.notice
  });
}

/** No leader moves the character, and nothing has taken it. */
function goesItsOwnWay(parts: Pick<WayAheadParts, 'tracker' | 'taken'>): boolean {
  return parts.tracker.current.party.following === null && !parts.taken();
}

/** What is ahead of the character now, or null where that cannot be said. */
export function wayAhead(parts: WayAheadParts): WayAhead | null {
  const { walker, loops } = parts;
  if (!goesItsOwnWay(parts)) return null;
  const { kind, resumable } = parts.movement();
  if (kind === 'route' && !walker.walking && resumable) return null;
  const steps = walker.remaining;
  const place = loops.place;
  // A walk the player asked for is what is ahead, whatever lap was stopped for it.
  if (place === null || kind === 'route') {
    const to = steps.at(-1)?.to ?? '';
    return { key: `walk:${to}`, steps, lap: null, onLap: false, supplies: [] };
  }
  const lap = lapAhead(parts.errands, place.loop, place.index);
  return { ...lap, key: `lap:${loops.lapRun}`, steps, onLap: place.lapBegunAt !== null };
}

/** A loop heading for its stop `heading`, as what is ahead. */
export function lapAhead(errands: WayAheadParts['errands'], loop: Loop, heading: number): WayAhead {
  return {
    key: `start:${loop.name}`,
    steps: [],
    lap: () => lapRooms(errands, loop, heading),
    onLap: false,
    supplies: loop.supplies ?? []
  };
}

/** The loop's stops in the order walked, back to the first; null where the realm cannot place one. */
function lapRooms(errands: WayAheadParts['errands'], loop: Loop, heading: number): LapRooms | null {
  const placed = loop.stops.map((stop) => errands.stopRoom(splitStop(stop)));
  const rooms = placed.filter((room): room is RoomId => room !== null);
  const joins = placed[heading] ?? null;
  if (rooms.length < placed.length || joins === null) return null;
  // A bounce walks back down its own list; a ring goes from the last stop to the first.
  const back = loop.bounce === true ? rooms.toReversed() : rooms.slice(0, 1);
  return { joins, rooms: [...rooms, ...back] };
}
