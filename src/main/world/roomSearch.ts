/**
 * What a room search field answers (`Invoke.searchRooms`), each room once.
 * A `map/room` is that room alone or nothing: a name search for a reference
 * that misses would fail again and blame the wrong thing. Nothing typed is
 * the latest few rooms walked to (user, 2026-10-10). Anything else is scored
 * against the realm's room names and MegaMUD's (`shared/nameMatch.ts`) and
 * listed best score first, equal scores nearest first (the user, 2026-12-11);
 * the room a MegaMUD code names scores as a name typed in full. The rooms
 * walked to before come first, as the block the lists head *Recent*, best
 * score first then newest; one more than `recentWithin` under the best match
 * is left out, so a typo's match does not sit above the room typed in full.
 * `12 alley` lists that map's matches first (`shared/roomQuery.ts`). A name
 * is scored once, not once a room: under 1ms on MajorMUD's 1,776 names, 11 to
 * 19ms on 55,806 names with none repeated (measured 2026-12-11).
 */
import type { FoundRoom, VisitedDestination } from '../../shared/destinations';
import {
  nameScore,
  nameWords,
  readNameQuery,
  WHOLE_NAME,
  type NameQuery
} from '../../shared/nameMatch';
import type { RoomNickname } from '../../shared/roomNicknames';
import { readRoomQuery } from '../../shared/roomQuery';
import { nearestFirst, type StepsAway } from '../../shared/stepsAway';
import { asRoomReference, roomId, type RoomId, type WorldRoom } from '../../shared/world';
import type { NamedRoom, RoomNicknames } from './RoomNicknames';

export interface RoomSearchParts {
  world: {
    get(map: number, room: number): WorldRoom | undefined;
    /** Every room under its trimmed, lower-cased name. */
    roomsByName(): ReadonlyMap<string, readonly WorldRoom[]>;
  };
  nicknames: Pick<RoomNicknames, 'byCode' | 'listed' | 'nameOf'>;
  /** The rooms walked to, newest first, at most `limit`. */
  recent(limit: number): readonly VisitedDestination[];
  /** How many destinations a blank query lists. */
  recentShown: number;
  /** How many rooms MegaMUD's names may add. */
  nicknameRows: number;
  /** How many rooms the realm's own names may add. */
  nameRows: number;
  /** The lowest score a name is listed at (`shared/nameMatch.ts`). */
  scoreFloor: number;
  /** How far under the best score a room walked to before is still listed. */
  recentWithin: number;
  /**
   * The fewest moves to every room the world database has a way to from where the
   * character stands (`navigation/reach.ts` › `neighbourhoodOf`); null while
   * the client does not know where that is.
   */
  steps: ReadonlyMap<RoomId, number> | null;
}

interface Scored<T> {
  row: T;
  score: number;
}

const bestFirst = (a: { score: number }, b: { score: number }): number => b.score - a.score;

/** `rows` best score first, equal scores nearest first, then in the order they came. */
function ranked<T>(rows: readonly Scored<T>[], away: (row: T) => StepsAway): Scored<T>[] {
  return nearestFirst(rows, (each) => away(each.row)).sort(bestFirst);
}

/**
 * The rooms of the best-scoring names, enough to fill `limit`, with every
 * room that ties the last score. Cut by name before the rooms are ranked:
 * `e` is in the names of 48,623 of GreaterMUD's 55,806 rooms.
 */
function bestNamed(
  asked: NameQuery,
  names: ReadonlyMap<string, readonly WorldRoom[]>,
  floor: number,
  limit: number,
  kept: (room: WorldRoom) => boolean
): Scored<WorldRoom>[] {
  const scored: Array<{ score: number; rooms: readonly WorldRoom[] }> = [];
  for (const [name, rooms] of names) {
    const score = nameScore(asked, nameWords(name));
    if (score >= floor) scored.push({ score, rooms });
  }
  scored.sort(bestFirst);
  const best: Scored<WorldRoom>[] = [];
  let last = 0;
  for (const { score, rooms } of scored) {
    if (best.length >= limit && score < last) break;
    for (const room of rooms) if (kept(room)) best.push({ row: room, score });
    last = score;
  }
  return best;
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

  /*
   * A recorded destination is resolved against the realm rather than drawn
   * from the record: `world.database` is a per-character setting, and a row
   * whose id the realm no longer has would plan a route to nowhere. It stays
   * in the file, because the realm may be swapped back.
   */
  const walkedTo = (limit: number): FoundRoom[] =>
    parts.recent(limit).flatMap((entry) => {
      const at = asRoomReference(entry.id);
      const room = at === null ? undefined : world.get(at.map, at.room);
      return room === undefined ? [] : [found(room, entry.at)];
    });
  if (query.trim().length === 0) return walkedTo(parts.recentShown);

  const everWalked = walkedTo(Number.POSITIVE_INFINITY);
  const walked = new Set(everWalked.map((row) => roomId(row.map, row.room)));
  const named = (each: NamedRoom): FoundRoom => found(each.room, null, each.nickname);
  /** The answer for `text`, on one map or, with `map` null, on any. */
  const matching = (
    text: string,
    map: number | null
  ): { recent: FoundRoom[]; others: FoundRoom[] } => {
    const kept = (room: WorldRoom): boolean => map === null || room.map === map;
    const asked = readNameQuery(text);
    const coded = nicknames.byCode(text);
    const byNickname =
      asked === null
        ? []
        : nicknames.listed.flatMap((each): Scored<NamedRoom>[] => {
            if (!kept(each.named.room)) return [];
            const score = nameScore(asked, each.words);
            return score >= parts.scoreFloor ? [{ row: each.named, score }] : [];
          });
    const byName =
      asked === null
        ? []
        : bestNamed(asked, world.roomsByName(), parts.scoreFloor, parts.nameRows, kept);
    const byCode: Scored<NamedRoom>[] =
      coded === null || !kept(coded.room) ? [] : [{ row: coded, score: WHOLE_NAME }];
    const asFound = ({ row, score }: Scored<NamedRoom>): Scored<FoundRoom> => ({
      row: named(row),
      score
    });
    const rows = ranked<FoundRoom>(
      [
        ...byCode.map(asFound),
        ...ranked(byNickname, (each) => away(each.room))
          .slice(0, parts.nicknameRows)
          .map(asFound),
        ...ranked(byName, away)
          .slice(0, parts.nameRows)
          .map(({ row, score }) => ({ row: found(row, null), score }))
      ],
      (row) => row.steps
    );

    /** The best score each room has by its code or a MegaMUD name, before any list is cut. */
    const reached = new Map<RoomId, number>();
    for (const { row, score } of [...byCode, ...byNickname]) {
      const id = roomId(row.room.map, row.room.room);
      reached.set(id, Math.max(reached.get(id) ?? 0, score));
    }
    const before = everWalked.filter(kept).flatMap((row): Scored<FoundRoom>[] => {
      const own = asked === null ? 0 : nameScore(asked, nameWords(row.name));
      const score = Math.max(own, reached.get(roomId(row.map, row.room)) ?? 0);
      return score >= parts.scoreFloor ? [{ row, score }] : [];
    });
    const best = before.reduce((most, each) => Math.max(most, each.score), rows[0]?.score ?? 0);
    return {
      // Sorted as they came, newest first, so equal scores stay so.
      recent: before
        .filter((each) => each.score >= best - parts.recentWithin)
        .sort(bestFirst)
        .map((each) => each.row),
      others: rows.map((each) => each.row).filter((row) => !walked.has(roomId(row.map, row.room)))
    };
  };
  const whole = matching(query, null);
  const onMap = read.kind === 'onMap' ? matching(read.text, read.map) : { recent: [], others: [] };
  const seen = new Set<string>();
  return [...onMap.recent, ...whole.recent, ...onMap.others, ...whole.others].filter((row) => {
    const id = roomId(row.map, row.room);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
