/**
 * What each character sees and kills of its realm's bosses, written to the
 * realm's record (`BossBook`) and handed to the Bosses card as rows.
 *
 * App-wide like `BossWatch`: the record is the realm's, so one character's
 * kill moves the card of every other on that realm. A sighting is read off the
 * room as pushed (`Also here:`), a kill off the fight as recorded. A boss that
 * never leaves its one room is also noted missing when a character walks in
 * and it is not there: the server brings a due one back before it shows the
 * room (GreaterMUD `Player.EnteringRoom`), so an empty room is a kill by
 * somebody else.
 */
import { readBoss, type Boss, type BossEvent } from '../../shared/bosses';
import { deathNamed, type Block } from '../../shared/blocks';
import { isBlinding, type CharacterState, type Room } from '../../shared/character';
import { certainRoom, type CertainRoom } from '../../shared/descriptions';
import type { FightRecord } from '../../shared/fights';
import type { SessionId } from '../../shared/ipc';
import type { KillsOf } from '../../shared/mapPiece';
import { errorMessage } from '../../shared/values';
import type { BossBook } from '../world/BossBook';
import { realmBosses, type BossGraph, type RealmBoss } from '../world/bosses';
import type { WorldGraph } from '../world/WorldGraph';

type RecordGraph = BossGraph & Pick<WorldGraph, 'mobAsPrinted'>;

export interface BossRecordsDeps<W extends RecordGraph> {
  /** The character's realm; undefined with no realm data. */
  world(id: SessionId): W | undefined;
  /** The record of the realm the character plays; undefined with no realm data. */
  book(id: SessionId): BossBook | undefined;
  /** When the character last killed each named monster, off its fight log (`killsFrom`). */
  kills(id: SessionId, world: W): KillsOf;
  publish(id: SessionId, bosses: Boss[]): void;
  /** Written to the character's activity log. */
  record(id: SessionId, text: string): void;
  /** The clock; `Date.now` when omitted. */
  now?: () => number;
}

/** What one character's card was last sent, and the room it stands in. */
interface Told {
  book: BossBook;
  revision: number;
  at: CertainRoom | null;
}

type Fight = Pick<FightRecord, 'at' | 'mob' | 'killed' | 'room' | 'roomName' | 'killingBlow'>;

/** A realm's bosses by name: one name can hold two regen times. */
type ByName = ReadonlyMap<string, readonly RealmBoss[]>;

export class BossRecords<W extends RecordGraph> {
  private readonly told = new Map<SessionId, Told>();
  private readonly names = new WeakMap<BossGraph, ByName>();
  private readonly now: () => number;

  constructor(private readonly deps: BossRecordsDeps<W>) {
    this.now = deps.now ?? (() => Date.now());
  }

  /** A character as pushed: called on every push, so a room with no boss costs one look a monster. */
  saw(id: SessionId, state: Pick<CharacterState, 'phase' | 'room'>): void {
    const world = this.deps.world(id);
    const book = this.deps.book(id);
    if (world === undefined || book === undefined) return;
    const told = this.toldOf(id, world, book);
    // The room outlives the socket, and what stood in it does not.
    const at = state.phase === 'in-game' ? certainRoom(state.room) : null;
    if (at === null || isBlinding(state.room.light)) {
      told.at = null;
    } else {
      const entered = told.at?.room !== at.room;
      told.at = at;
      const here = this.bossesIn(world, state.room);
      for (const name of here) this.sighted(id, book, name, at);
      if (entered) this.missing(id, world, book, here, at);
    }
    this.tell(book);
  }

  /** A line as read: the one a boss dies with, the only word of a death by a room spell. */
  heard(id: SessionId, block: Block): void {
    const named = deathNamed(block);
    if (named === null) return;
    const at = this.told.get(id)?.at ?? null;
    this.died(id, named, {
      at: block.at,
      kind: 'killed',
      room: at?.room ?? null,
      roomName: at?.name ?? null,
      by: null
    });
  }

  /** A fight as recorded, some time after the death: it knows who struck last. */
  fought(id: SessionId, fight: Fight): void {
    if (!fight.killed) return;
    this.died(id, fight.mob, {
      at: fight.at,
      kind: 'killed',
      room: fight.room,
      roomName: fight.roomName,
      by: fight.killingBlow ?? null
    });
  }

  private died(id: SessionId, printed: string, event: BossEvent): void {
    const world = this.deps.world(id);
    const book = this.deps.book(id);
    if (world === undefined || book === undefined) return;
    const name = this.bossNamed(world, printed);
    if (name === null) return;
    if (book.killed(name, event, this.regenOf(world, name))) {
      this.deps.record(id, `boss killed: ${name} at ${placeText(event)}, by ${event.by ?? '?'}`);
    }
    this.tell(book);
  }

  /** The shortest regen time of a name: two kills closer than that cannot both be. */
  private regenOf(world: W, name: string): number {
    return Math.min(...(this.byName(world).get(name) ?? []).map((boss) => boss.regenHours));
  }

  /** The card's rows for a character: every boss of its realm met by anyone here. */
  rows(id: SessionId): Boss[] {
    const world = this.deps.world(id);
    const book = this.deps.book(id);
    if (world === undefined || book === undefined) return [];
    // A character offline is pushed nothing, so its fight log is read when its card is asked for.
    this.toldOf(id, world, book);
    return rowsOf(this.byName(world), book);
  }

  /** A character closed. */
  forget(id: SessionId): void {
    this.told.delete(id);
  }

  /** What this character was last told; a realm it was not yet told of is read first. */
  private toldOf(id: SessionId, world: W, book: BossBook): Told {
    const had = this.told.get(id);
    if (had?.book === book) return had;
    const fresh: Told = { book, revision: -1, at: null };
    this.told.set(id, fresh);
    void this.recall(id, world, book);
    return fresh;
  }

  /**
   * The kills made before the record existed, off the character's own fight
   * log: when, and not where. Never rejects; a log that cannot be read is said
   * in the activity log and the card goes on without it.
   */
  private async recall(id: SessionId, world: W, book: BossBook): Promise<void> {
    try {
      const kills = await this.deps.kills(id, world)([...this.byName(world).keys()]);
      // The character may have closed or changed realm during the read.
      if (this.told.get(id)?.book !== book) return;
      for (const [name, at] of kills) {
        const kill = { at, kind: 'killed', room: null, roomName: null, by: null } as const;
        book.killed(name, kill, this.regenOf(world, name));
      }
      this.tell(book);
    } catch (error) {
      this.deps.record(id, `boss record: kills unreadable: ${errorMessage(error)}`);
    }
  }

  private sighted(id: SessionId, book: BossBook, name: string, at: CertainRoom): void {
    const event = eventAt('seen', at, this.now());
    if (book.seen(name, event)) this.deps.record(id, `boss seen: ${name} at ${placeText(event)}`);
  }

  private missing(
    id: SessionId,
    world: W,
    book: BossBook,
    here: ReadonlySet<string>,
    at: CertainRoom
  ): void {
    const now = this.now();
    for (const boss of realmBosses(world)) {
      const [home, another] = boss.rooms;
      if (boss.placing !== 'room' || !boss.stays || home?.room !== at.room) continue;
      if (another !== undefined || here.has(boss.name)) continue;
      // One the record has down is expected to be missing.
      const events = eventsOf(this.byName(world), boss, book);
      if (readBoss(rowOf(boss, events), now).standing === 'down') continue;
      const event = eventAt('gone', at, now);
      if (book.gone(boss.name, event, boss.regenHours)) {
        this.deps.record(id, `boss not there: ${boss.name} at ${placeText(event)}`);
      }
    }
  }

  /** Every character on this record whose card is behind it. */
  private tell(book: BossBook): void {
    for (const [id, told] of this.told) {
      if (told.book !== book || told.revision === book.revision) continue;
      told.revision = book.revision;
      this.deps.publish(id, this.rows(id));
    }
  }

  private bossesIn(world: W, room: Room): Set<string> {
    const here = new Set<string>();
    for (const who of room.occupants) {
      if (who.kind !== 'mob' || who.charmed) continue;
      const name = this.bossNamed(world, who.name);
      if (name !== null) here.add(name);
    }
    return here;
  }

  /** The boss a printed name is, modifier and all; null for anything else. */
  private bossNamed(world: W, printed: string): string | null {
    const name = world.mobAsPrinted(printed)?.name;
    return name !== undefined && this.byName(world).has(name) ? name : null;
  }

  private byName(world: BossGraph): ByName {
    const had = this.names.get(world);
    if (had !== undefined) return had;
    const names = new Map<string, RealmBoss[]>();
    for (const boss of realmBosses(world)) {
      names.set(boss.name, [...(names.get(boss.name) ?? []), boss]);
    }
    this.names.set(world, names);
    return names;
  }
}

function eventAt(kind: 'seen' | 'gone', at: CertainRoom, now: number): BossEvent {
  return { at: now, kind, room: at.room, roomName: at.name, by: null };
}

function placeText(event: BossEvent): string {
  return `${event.roomName ?? '?'} ${event.room ?? '?'}`;
}

function rowOf(boss: RealmBoss, events: readonly BossEvent[]): Boss {
  const [home, another] = boss.rooms;
  return {
    name: boss.name,
    regenHours: boss.regenHours,
    placing: boss.placing,
    home: another === undefined ? (home ?? null) : null,
    say: boss.say,
    events: [...events]
  };
}

/** What is on record of one entry. Where a name holds two regen times, an event in the other's room is the other's. */
function eventsOf(bosses: ByName, boss: RealmBoss, book: BossBook): BossEvent[] {
  const others = (bosses.get(boss.name) ?? []).filter((other) => other !== boss);
  const isIn = (one: RealmBoss, event: BossEvent): boolean =>
    one.rooms.some((kept) => kept.room === event.room);
  return book
    .of(boss.name)
    .filter((event) => isIn(boss, event) || !others.some((other) => isIn(other, event)));
}

function rowsOf(bosses: ByName, book: BossBook): Boss[] {
  return [...bosses.values()].flat().flatMap((boss) => {
    const events = eventsOf(bosses, boss, book);
    return events.length === 0 ? [] : [rowOf(boss, events)];
  });
}
