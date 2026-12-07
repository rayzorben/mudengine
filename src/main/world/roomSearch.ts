/**
 * What a room search field answers (`Invoke.searchRooms`): the palette, the
 * route panel, the Map card's fields and the loop builder all ask this. In
 * order, each room once:
 *
 * 1. a `map/room` is that room alone, or nothing: a reference that misses is
 *    a room the realm does not have, and a name search for `1/99999` would
 *    fail a second time and blame the wrong thing;
 * 2. the rooms this realm has been walked to, newest first (`DestinationBook`);
 *    with nothing typed, the latest few and nothing else (user, 2026-10-10);
 * 3. the room a MegaMUD code names (`vxdf`), with the rest still listed after
 *    it, since codes such as `TOMB` and `POOL` are words people search by;
 * 4. the rooms MegaMUD's goto list names so (`RoomNicknames`);
 * 5. the realm's own substring match on room names.
 *
 * A number then words (`12 alley`) lists 2 to 5 for the words on that map
 * first, then for the whole line (`shared/roomQuery.ts`).
 *
 * Once the client knows where the character stands, 4 and 5 are listed
 * together nearest first, each the nearest so many of every match rather
 * than the first so many its list holds (the user, 2026-12-06). The rooms
 * walked to before stay newest first. Ranking every match of `e`, 48,623 of
 * GreaterMUD's 55,806 rooms, took 14ms (measured 2026-12-06).
 *
 * Every row carries MegaMUD's name for its room where there is one, and how
 * many moves away it is (`shared/stepsAway.ts`).
 */
import type { FoundRoom, VisitedDestination } from '../../shared/destinations';
import type { RoomNickname } from '../../shared/roomNicknames';
import { readRoomQuery } from '../../shared/roomQuery';
import { nearestFirst, type StepsAway } from '../../shared/stepsAway';
import { asRoomReference, roomId, type RoomId, type WorldRoom } from '../../shared/world';
import type { NamedRoom, RoomNicknames } from './RoomNicknames';

export interface RoomSearchParts {
  world: {
    get(map: number, room: number): WorldRoom | undefined;
    searchByName(query: string, limit: number): WorldRoom[];
  };
  nicknames: Pick<RoomNicknames, 'byCode' | 'search' | 'nameOf'>;
  /** The destinations matching `query`, newest first, at most `limit`. */
  recent(query: string, limit: number): readonly VisitedDestination[];
  /** How many destinations a blank query lists. */
  recentShown: number;
  /** How many rooms MegaMUD's names may add. */
  nicknameRows: number;
  /** How many rooms the realm's own names may add. */
  nameRows: number;
  /**
   * The fewest moves to every room the world database has a way to from where the
   * character stands (`navigation/reach.ts` › `neighbourhoodOf`); null while
   * the client does not know where that is.
   */
  steps: ReadonlyMap<RoomId, number> | null;
}

export function findRooms(query: string, parts: RoomSearchParts): FoundRoom[] {
  const { world, nicknames } = parts;
  // A sweep that holds nothing started from a room the realm does not have: nothing was measured.
  const measured = parts.steps !== null && parts.steps.size > 0 ? parts.steps : null;
  const away = (room: WorldRoom): StepsAway =>
    measured === null ? null : (measured.get(roomId(room.map, room.room)) ?? 'none');
  const found = (
    room: WorldRoom,
    visitedAt: number | null,
    nickname: RoomNickname | null = null
  ): FoundRoom => ({
    ...room,
    visitedAt,
    steps: away(room),
    nickname: nickname ?? nicknames.nameOf(roomId(room.map, room.room))
  });

  const read = readRoomQuery(query);
  if (read.kind === 'room') {
    const room = world.get(read.at.map, read.at.room);
    return room === undefined ? [] : [found(room, null)];
  }

  const blank = query.trim().length === 0;
  /*
   * A recorded destination is resolved against the realm rather than drawn
   * from the record: `world.database` is a per-character setting, and a row
   * whose id the realm no longer has would plan a route to nowhere. It stays
   * in the file, because the realm may be swapped back.
   */
  const walkedTo = (text: string, limit: number): FoundRoom[] =>
    parts.recent(text, limit).flatMap((entry) => {
      const at = asRoomReference(entry.id);
      const room = at === null ? undefined : world.get(at.map, at.room);
      return room === undefined ? [] : [found(room, entry.at)];
    });
  if (blank) return walkedTo(query, parts.recentShown);

  const named = (each: NamedRoom): FoundRoom => found(each.room, null, each.nickname);
  /** Every list's answer for `text`, on one map or, with `map` null, on any. */
  const matching = (text: string, map: number | null): FoundRoom[] => {
    const kept = (room: WorldRoom): boolean => map === null || room.map === map;
    // Ranked before the cap: the nearest of every match, not of the first few a list holds.
    const closest = <T>(
      search: (limit: number) => T[],
      limit: number,
      room: (row: T) => WorldRoom
    ): T[] => {
      if (measured === null && map === null) return search(limit);
      const every = search(Number.POSITIVE_INFINITY).filter((row) => kept(room(row)));
      const ranked = measured === null ? every : nearestFirst(every, (row) => away(room(row)));
      return ranked.slice(0, limit);
    };
    const coded = nicknames.byCode(text);
    return [
      ...walkedTo(text, Number.POSITIVE_INFINITY).filter(kept),
      ...(coded === null || !kept(coded.room) ? [] : [named(coded)]),
      ...nearestFirst(
        [
          ...closest(
            (limit) => nicknames.search(text, limit),
            parts.nicknameRows,
            (each) => each.room
          ).map(named),
          ...closest(
            (limit) => world.searchByName(text, limit),
            parts.nameRows,
            (room) => room
          ).map((room) => found(room, null))
        ],
        (row) => row.steps
      )
    ];
  };
  const rows =
    read.kind === 'onMap'
      ? [...matching(read.text, read.map), ...matching(query, null)]
      : matching(query, null);
  const seen = new Set<string>();
  return rows.filter((row) => {
    const id = roomId(row.map, row.room);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
