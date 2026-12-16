/**
 * How the odds book answers a reader (`oddsReaders`), over the book itself
 * (`session/OddsBook.ts`) or over its fights as a table, for a route read
 * planned on the route worker (`routeRead.ts`): the fights the open book
 * holds and each fight's last run under any book. A fight the table lacks is
 * said back (`FightOwed`), and main puts it to the book by the reader that
 * asked it.
 */
import { waitsToBeStruck, type Standing } from '../../shared/mobs';
import type { Odds } from '../../shared/survival';
import { lairKey, roomId, type RoomId, type WorldRoom } from '../../shared/world';
import { mobRowName } from './rowNames';
import type { WorldGraph } from './WorldGraph';

/**
 * How a lair is met: hunted, every monster struck in turn, or run past, where
 * nobody is struck and what waits to be struck stays out of it (todo 31).
 */
export type LairWay = 'hunt' | 'pass';

/**
 * The fight a lair is, and the key its odds are kept under. A pass where
 * nothing waits to be struck is the hunt's fight, so it shares the hunt's key
 * and is never run twice.
 */
export function lairFight(
  world: Pick<WorldGraph, 'lairEntities'> | undefined,
  room: WorldRoom,
  way: LairWay,
  standing: Standing
): { key: string; way: LairWay } {
  const key = lairKey(room.lair ?? '');
  const someWait =
    way === 'pass' &&
    (world?.lairEntities(room) ?? []).some((entity) => waitsToBeStruck(entity, standing));
  return someWait ? { key: `${key}#pass`, way: 'pass' } : { key, way: 'hunt' };
}

/** What a monster's fight alone is asked and told by, from its realm row name. */
export function mobFightId(row: string): string {
  return `mob:${row}`;
}

/** What a lair's fight is asked and told by, from `lairFight`'s key. */
export function lairFightId(key: string): string {
  return `lair:${key}`;
}

/** The book as plain data: it crosses to the worker. */
export interface OddsTable {
  /** Whether a book is open; with none every fight is unread. */
  open: boolean;
  /** The open book's monsters fought alone, by realm row name. */
  mobs: ReadonlyMap<string, Odds>;
  /** Its lairs, by `lairFight`'s key. */
  lairs: ReadonlyMap<string, Odds>;
  /** Each fight's last run under any book, by `mobFightId` or `lairFightId`. */
  latest: ReadonlyMap<string, Odds>;
}

/**
 * A fight the table lacked. `asked` is a reader's own ask (`mob`, `lair`,
 * `pass`), which the book runs first; without it a search read the fight
 * (`mobKnown`, `lairKnown`, `passKnown`), which the book runs after.
 */
export type FightOwed =
  | { kind: 'mob'; name: string; asked: boolean }
  | { kind: 'lair'; room: RoomId; way: LairWay; asked: boolean };

/** The book's six readers. */
export interface OddsReaders {
  mob(name: string): Odds;
  mobKnown(name: string): Odds;
  lair(room: WorldRoom): Odds;
  lairKnown(room: WorldRoom): Odds;
  pass(room: WorldRoom): Odds;
  passKnown(room: WorldRoom): Odds;
}

/**
 * A fight a reader was asked that the open book has not run: the fight as the
 * book runs it (`lairFight`), and for a lair the way the reader met it (`met`),
 * which is a pass even where the pass is the hunt's fight.
 */
export type FightMissed =
  | { kind: 'mob'; row: string; asked: boolean }
  | { kind: 'lair'; room: WorldRoom; key: string; way: LairWay; met: LairWay; asked: boolean };

const UNREAD: Odds = { kind: 'unread' };
const PENDING: Odds = { kind: 'pending' };
/** A fight nobody can run: a room with no lair, a monster the realm has no numbers for. */
export const UNRUN: Odds = { kind: 'unrun' };

/**
 * The book's six readers over what it holds when asked (`table`), for a
 * character of `standing`: with no book open a fight is unread, and a room
 * with no lair has none to run. A fight the open book has not run is told to
 * `missed`, then answered with its last run under any book (`earlier`), for
 * figures the character had before, else pending. The book reads itself
 * through these, and so does a plan made over its table (`tableOdds`).
 */
export function oddsReaders(
  world: Pick<WorldGraph, 'lairEntities' | 'mobAsPrinted'> | undefined,
  table: () => OddsTable,
  standing: () => Standing,
  missed: (fight: FightMissed) => void
): OddsReaders {
  const mob = (name: string, asked: boolean): Odds => {
    const held = table();
    if (!held.open) return UNREAD;
    // The realm's row behind a printed name, so one fight is run for every spelling.
    const row = mobRowName(world, name);
    const known = held.mobs.get(row);
    if (known !== undefined) return known;
    missed({ kind: 'mob', row, asked });
    return held.latest.get(mobFightId(row)) ?? PENDING;
  };
  const lair = (room: WorldRoom, way: LairWay, asked: boolean): Odds => {
    if (room.lair === undefined) return UNRUN;
    const held = table();
    if (!held.open) return UNREAD;
    const fight = lairFight(world, room, way, standing());
    const known = held.lairs.get(fight.key);
    if (known !== undefined) return known;
    missed({ kind: 'lair', room, ...fight, met: way, asked });
    return held.latest.get(lairFightId(fight.key)) ?? PENDING;
  };
  return {
    mob: (name) => mob(name, true),
    mobKnown: (name) => mob(name, false),
    lair: (room) => lair(room, 'hunt', true),
    lairKnown: (room) => lair(room, 'hunt', false),
    pass: (room) => lair(room, 'pass', true),
    passKnown: (room) => lair(room, 'pass', false)
  };
}

/**
 * The book's readers over `table` for a character of this standing, and the
 * fights they were asked that it lacked, each once per way of asking.
 */
export function tableOdds(
  world: Pick<WorldGraph, 'lairEntities' | 'mobAsPrinted'>,
  table: OddsTable,
  standing: Standing
): { readers: OddsReaders; owed(): FightOwed[] } {
  const owed = new Map<string, FightOwed>();
  const readers = oddsReaders(
    world,
    () => table,
    () => standing,
    (fight) => {
      const { asked } = fight;
      if (fight.kind === 'mob') {
        owed.set(`${asked}|${mobFightId(fight.row)}`, { kind: 'mob', name: fight.row, asked });
        return;
      }
      const room = roomId(fight.room.map, fight.room.room);
      owed.set(`${asked}|${lairFightId(fight.key)}`, { kind: 'lair', room, way: fight.met, asked });
    }
  );
  return { readers, owed: () => [...owed.values()] };
}

/**
 * Puts to the book the fights a plan made over its table found unrun, each by
 * the reader that asked it there, so the book queues them as it would have.
 */
export function putToBook(
  book: OddsReaders,
  roomOf: (id: RoomId) => WorldRoom | undefined,
  owed: readonly FightOwed[]
): void {
  for (const fight of owed) {
    if (fight.kind === 'mob') {
      if (fight.asked) book.mob(fight.name);
      else book.mobKnown(fight.name);
      continue;
    }
    const room = roomOf(fight.room);
    if (room === undefined) continue;
    if (fight.way === 'hunt') {
      if (fight.asked) book.lair(room);
      else book.lairKnown(room);
    } else if (fight.asked) book.pass(room);
    else book.passKnown(room);
  }
}
