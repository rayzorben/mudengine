/**
 * What a room search field asks (`Invoke.searchRooms`, `world/roomSearch.ts`):
 * the character's realm, its walked destinations and MegaMUD's names, and
 * the steps to every room from where the character stands. That sweep is
 * kept while the same realm is asked from the same room, so a keystroke does
 * not sweep again: 45ms on GreaterMUD's 55,806 rooms (measured 2026-12-06).
 */
import type { CharacterState } from '../../shared/character';
import type { FoundRoom, VisitedDestination } from '../../shared/destinations';
import { Invoke, type SessionId } from '../../shared/ipc';
import { roomAddress, type RoomId } from '../../shared/world';
import type { Transport } from '../host/Host';
import { neighbourhoodOf } from '../world/navigation/reach';
import { findRooms, type RoomSearchParts } from '../world/roomSearch';
import type { WorldGraph } from '../world/WorldGraph';
import { tuning } from '../app/tuning';

/** The realm a search reads: its rooms by name and address, and its ways for the sweep. */
type SearchedWorld = RoomSearchParts['world'] & Pick<WorldGraph, 'withinSteps'>;

export interface RoomSearchHandlerDeps {
  transport: Pick<Transport, 'handle'>;
  /** The realm the character plays with MegaMUD's names on it, or undefined where none is read. */
  realm(
    id: SessionId
  ): { world: SearchedWorld; nicknames: RoomSearchParts['nicknames'] } | undefined;
  /** The character's destinations, newest first, at most `limit`. */
  recent(id: SessionId, limit: number): readonly VisitedDestination[];
  /** The character's session, or undefined where it is not loaded. */
  session(id: SessionId): { readonly character: Pick<CharacterState, 'room'> } | undefined;
}

export function handleRoomSearch(deps: RoomSearchHandlerDeps): void {
  /** The last sweep. One is kept: a search is typed for one character at a time. */
  let kept: { world: SearchedWorld; from: RoomId; steps: ReadonlyMap<RoomId, number> } | null =
    null;
  const stepsFrom = (world: SearchedWorld, from: RoomId): ReadonlyMap<RoomId, number> => {
    if (kept === null || kept.world !== world || kept.from !== from) {
      kept = { world, from, steps: neighbourhoodOf(world, from) };
    }
    return kept.steps;
  };

  deps.transport.handle(
    Invoke.searchRooms,
    (_caller, id: SessionId, query: string): FoundRoom[] => {
      const realm = deps.realm(id);
      if (realm === undefined) return [];
      const { destinationsShown, nicknamesShown, roomsShown } = tuning().records;
      const loaded = deps.session(id);
      const here = loaded === undefined ? null : roomAddress(loaded.character.room);
      return findRooms(query, {
        ...realm,
        recent: (limit) => deps.recent(id, limit),
        recentShown: destinationsShown,
        nicknameRows: nicknamesShown,
        nameRows: roomsShown,
        scoreFloor: tuning().records.roomScoreFloor,
        recentWithin: tuning().records.recentScoreWithin,
        steps: here === null ? null : stepsFrom(realm.world, here)
      });
    }
  );
}
