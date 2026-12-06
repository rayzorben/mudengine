/**
 * Where a character has actually been told to go, and when it last went there.
 *
 * The realm holds 55,806 rooms and `searchByName` is a capped substring match
 * in build order, so typing `forest` answers with whichever hundred forests the
 * world file happens to list first. Most of them are places nobody has ever
 * been. The one the player means is almost always one they have walked to
 * before — `Forest Cavern`, not the two hundred `Darkwood Forest`s ahead of it
 * — and the client already knows which those are, because it planned the route.
 *
 * So a destination is written down when a walk the player asked for is
 * *started* toward it (`Travel.startAsked`: the palette, the route panel, the
 * console's menu), and every room search (the palette, the route panel, the
 * Map card's fields, the loop builder) puts its matches above the realm's own
 * answer, under *Recent*. A loop's legs, an errand's trips, a retreat and a
 * step back are walks nobody named a room for, and are not written (todo 28).
 *
 * **One list per character** (the user, 2026-11-03). It was one list per realm
 * until then, and four characters on a realm buried each one's own places
 * under the others' walks. Each character started from that shared list as it
 * stood (`Migration.ts` › `theWalksBecameEachCharacters`). Inside a character's
 * list the rows are still filed by world, since a room id only means a place
 * in the data that defines it.
 *
 * **Started, not arrived.** The walk is what states the intent, and it is the
 * intent this list is for: a route that failed half way is still the place the
 * player was looking for, and will be looked for again — most likely *because*
 * it failed. Recording only arrivals would drop exactly the destinations
 * somebody is about to retype.
 *
 * Dependency-free: main keeps and persists it, the renderer reads the rows a
 * search answers with.
 */
import { latestFirst } from './recent';
import type { RoomNickname } from './roomNicknames';
import type { Distanced } from './stepsAway';
import type { WorldRoom } from './world';

/** One place a character was sent, and the last time it was. */
export interface VisitedDestination {
  /**
   * The room's id, `map/room` — the realm's own address for it, and the key.
   *
   * Keyed by id rather than by name because thirteen rooms share the name
   * `Town Gates`: a name-keyed list would answer a search with one row standing
   * for thirteen different places, and walking it would be a coin toss.
   */
  id: string;
  /** The room's name as the realm spells it, for matching and for showing. */
  name: string;
  /** When it was last walked to, epoch milliseconds. */
  at: number;
  /**
   * How many times a walk has been started toward it.
   *
   * Kept but deliberately **not** ranked on: the order is recency, because a
   * place visited fifty times last month is not what somebody is typing now.
   * It is here because it is free to keep and cannot be recovered later.
   */
  visits: number;
}

/**
 * When this machine last walked to a room the search is offering, if ever.
 *
 * Carried *beside* the realm's row rather than on it: a `WorldRoom` is what the
 * realm data says, and where a character has walked is a fact about this
 * machine. A realm row with a `visitedAt` field would be one the realm file
 * cannot fill and every other consumer of a room would have to ignore — and the
 * route panel reads the whole room (its exits, its shop, its lair) off this
 * same answer, so the row itself stays whole.
 *
 * The *time*, not a boolean: the rows are ordered by it and the palette says
 * how long ago in words. A boolean would leave both to be recovered by asking a
 * second question.
 */
export interface Visited {
  visitedAt: number | null;
}

/** MegaMUD's name for a room a search offers, or null where its goto list has none. */
export interface Nicknamed {
  nickname: RoomNickname | null;
}

/** A room a search offers, with when it was last walked to, MegaMUD's name for it and how far it is. */
export type FoundRoom = WorldRoom & Visited & Nicknamed & Distanced;

/** Whether a found room was walked to before, which puts it under *Recent*. */
export const wasVisited = (room: Visited): boolean => room.visitedAt !== null;

/**
 * Fold one visit into a list, returning a new list in recency order.
 *
 * Pure, and the whole ranking decision, so the store and any reader cannot
 * disagree about what "most recent" means. Newest first: the caller takes the
 * first N matches and is done.
 *
 * A repeat visit **moves** its row rather than adding one, so the list holds
 * one row per room and the realm's size bounds it. Nothing is evicted: a room
 * walked to once, months ago, still ranks above the rooms of the same name
 * nobody has been to (user, 2026-10-10).
 */
export function rememberVisit(
  list: readonly VisitedDestination[],
  visit: { id: string; name: string; at: number }
): VisitedDestination[] {
  const id = visit.id.trim();
  const name = visit.name.trim();
  // A room with no id cannot be walked back to, and a nameless one cannot be
  // searched for. Neither is a destination; recording one would put a row in
  // the list that no query can ever match and no click can ever use.
  if (id.length === 0 || name.length === 0) return [...list];

  const previous = list.find((entry) => entry.id === id);
  const entry: VisitedDestination = {
    id,
    name,
    at: visit.at,
    visits: (previous?.visits ?? 0) + 1
  };

  return latestFirst(list, entry, (other) => other.id === id);
}

/**
 * The destinations matching what somebody has typed, newest first; with
 * nothing typed, the latest ones.
 *
 * The same two-word rule the card tables use (`lib/table.ts`): every term, from
 * anywhere in the name, so `bank god` finds `Bank of Godfrey`. Anything else
 * would be a second search vocabulary in a client that already has one.
 */
export function matchVisits(
  list: readonly VisitedDestination[],
  query: string,
  limit: number
): VisitedDestination[] {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
  if (terms.length === 0) return list.slice(0, Math.max(0, limit));
  return list
    .filter((entry) => {
      const name = entry.name.toLowerCase();
      return terms.every((term) => name.includes(term));
    })
    .slice(0, Math.max(0, limit));
}
