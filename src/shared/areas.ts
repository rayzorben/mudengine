/**
 * Where a room is, read off the realm's own names (the world has no area
 * names): the part of a room's name before its first comma, and MegaMUD's
 * goto-list folder where it names one (`RoomNickname.area`). The route
 * panel's legs and the map's areas read them the same way.
 */
import { textHash } from './hash';
import type { RoomId } from './world';

/**
 * The part of a room's name that says where it is: before the first comma,
 * as the realm writes `Darkwood Forest, Main Road`. Null for a room named for
 * its corner (`Intersection of Silver St. & Brass St.`, `Corner of Southwall
 * St. and Anchor St.`), which belongs to the street either side of it.
 */
export function areaWord(name: string): string | null {
  if (/^(intersection|corner) of /i.test(name)) return null;
  const cut = name.indexOf(',');
  const word = (cut === -1 ? name : name.slice(0, cut)).trim();
  return word === '' ? null : word;
}

/** The word said most often, the first of equals; null for none. */
export function mostOf(words: Iterable<string | null | undefined>): string | null {
  const counts = new Map<string, number>();
  for (const word of words) if (word) counts.set(word, (counts.get(word) ?? 0) + 1);
  let best: string | null = null;
  for (const [word, count] of counts) if (best === null || count > counts.get(best)!) best = word;
  return best;
}

/** A room as the map's areas read it. */
export interface AreaRoom {
  id: RoomId;
  name: string;
  x: number;
  y: number;
  /** MegaMUD's goto-list folder for it, which outranks its name. */
  areaName?: string;
}

/** One area on the map: its name, the rooms in it, where its name is written, and its hue. */
export interface MapArea {
  name: string;
  rooms: RoomId[];
  x: number;
  y: number;
  /** Its northernmost and southernmost rooms' `y`: how far its name may move to clear another. */
  top: number;
  bottom: number;
  /** Which of the area hues it wears, the same for a name wherever it is drawn. */
  hue: number;
}

/** How many area hues there are (`--map-area-0` to `--map-area-7`). */
export const AREA_HUES = 8;

/**
 * The map's rooms grouped into areas. Rooms joined by a corridor whose names
 * start the same are one stretch, a corner joins the stretch beside it, and a
 * stretch of fewer than `smallest` rooms joins its largest neighbour, so a
 * gate or a cell between two streets is not an area. Each area is named for
 * the MegaMUD folder most of its rooms sit in, else the word most of them
 * start with, and touching areas of one name are one.
 */
export function mapAreas(
  rooms: readonly AreaRoom[],
  links: ReadonlyArray<{ from: RoomId; to: RoomId }>,
  smallest: number
): { areas: MapArea[]; of: ReadonlyMap<RoomId, number> } {
  const index = new Map(rooms.map((room, at) => [room.id, at]));
  const parent = rooms.map((_, at) => at);
  const find = (at: number): number => {
    let root = at;
    while (parent[root] !== root) root = parent[root]!;
    while (parent[at] !== root) [at, parent[at]] = [parent[at]!, root];
    return root;
  };
  const join = (a: number, b: number): void => {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent[rb] = ra;
  };
  const word = rooms.map((room) => areaWord(room.name));
  const pairs = links.flatMap((link) => {
    const a = index.get(link.from);
    const b = index.get(link.to);
    return a === undefined || b === undefined ? [] : [[a, b] as const];
  });
  for (const [a, b] of pairs) if (word[a] !== null && word[a] === word[b]) join(a, b);
  // A corner joins the first stretch beside it.
  for (const [a, b] of pairs) {
    if (word[a] === null && word[b] !== null) join(b, a);
    else if (word[b] === null && word[a] !== null) join(a, b);
  }
  // A small stretch joins its largest neighbour, smallest first, the sizes kept as they join.
  const size = new Map<number, number>();
  rooms.forEach((_, at) => size.set(find(at), (size.get(find(at)) ?? 0) + 1));
  const beside = new Map<number, number[]>();
  const note = (from: number, to: number): void => {
    const list = beside.get(from);
    if (list) list.push(to);
    else beside.set(from, [to]);
  };
  for (const [a, b] of pairs) {
    const [ra, rb] = [find(a), find(b)];
    if (ra === rb) continue;
    note(ra, rb);
    note(rb, ra);
  }
  const small = [...size.entries()].filter(([, n]) => n < smallest).sort((a, b) => a[1] - b[1]);
  for (const [root] of small) {
    let best: number | null = null;
    for (const other of beside.get(root) ?? []) {
      const near = find(other);
      if (near !== find(root) && (best === null || size.get(near)! > size.get(best)!)) best = near;
    }
    if (best === null) continue;
    const merged = size.get(best)! + size.get(find(root))!;
    join(best, root);
    size.set(find(best), merged);
  }
  // Named by MegaMUD's folder, else the word most rooms carry.
  const groups = (): Map<number, number[]> => {
    const out = new Map<number, number[]>();
    rooms.forEach((_, at) => {
      const root = find(at);
      const list = out.get(root);
      if (list) list.push(at);
      else out.set(root, [at]);
    });
    return out;
  };
  const members = groups();
  const nameOf = new Map<number, string>();
  for (const [root, ats] of members) {
    nameOf.set(
      root,
      mostOf(ats.map((at) => rooms[at]!.areaName)) ??
        mostOf(ats.map((at) => word[at])) ??
        rooms[ats[0]!]!.name
    );
  }
  for (const [a, b] of pairs) {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb && nameOf.get(ra) === nameOf.get(rb)) join(a, b);
  }
  const grouped = groups();
  const areas: MapArea[] = [];
  const of = new Map<RoomId, number>();
  for (const ats of grouped.values()) {
    const named = nameOf.get(find(ats[0]!)) ?? nameOf.get(ats[0]!) ?? rooms[ats[0]!]!.name;
    const mx = ats.reduce((sum, at) => sum + rooms[at]!.x, 0) / ats.length;
    const my = ats.reduce((sum, at) => sum + rooms[at]!.y, 0) / ats.length;
    const anchor = ats.reduce((best, at) =>
      Math.hypot(rooms[at]!.x - mx, rooms[at]!.y - my) <
      Math.hypot(rooms[best]!.x - mx, rooms[best]!.y - my)
        ? at
        : best
    );
    for (const at of ats) of.set(rooms[at]!.id, areas.length);
    areas.push({
      name: named,
      rooms: ats.map((at) => rooms[at]!.id),
      x: rooms[anchor]!.x,
      y: rooms[anchor]!.y,
      top: ats.reduce((least, at) => Math.min(least, rooms[at]!.y), Infinity),
      bottom: ats.reduce((most, at) => Math.max(most, rooms[at]!.y), -Infinity),
      hue: hueOf(named)
    });
  }
  return { areas, of };
}

/** A name's hue: the same name always wears the same one. */
export function hueOf(name: string): number {
  return textHash(name) % AREA_HUES;
}
