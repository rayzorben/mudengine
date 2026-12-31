/**
 * The bosses a realm's characters have seen or killed, and where each stands
 * now: the Bosses card's rows, kept per realm played (`BossBook`). A boss is a
 * monster with a regen time of its own that can be fought (`realmBosses`). See
 * `mudengine-world` › `parts/lore.md` › *Bosses seen and killed are kept per
 * realm*.
 */
import { respawnOf } from './respawn';
import { HOUR_MS } from './values';
import type { RoomId } from './world';

export const BOSSES_VERSION = 1;

/** Seen alive, killed, or not in its room when a character walked in. */
export const BOSS_EVENT_KINDS = ['seen', 'killed', 'gone'] as const;
export type BossEventKind = (typeof BOSS_EVENT_KINDS)[number];

export interface BossEvent {
  /** Epoch ms: when it was last seen there, or the blow that killed it. */
  at: number;
  kind: BossEventKind;
  /** Null where the client was not sure of the room, or a kill came off the fight log's totals. */
  room: RoomId | null;
  roomName: string | null;
  /** Who landed the last blow; null for a sighting, or where nothing said. */
  by: string | null;
}

/** A room, and its name as the realm has it. */
export interface BossRoom {
  room: RoomId;
  roomName: string;
}

/** How the realm brings a boss into the game. */
export type BossPlacing = 'room' | 'command' | 'lair' | 'unknown';

/** One boss with a sighting or a kill on record. */
export interface Boss {
  name: string;
  regenHours: number;
  placing: BossPlacing;
  /** The one room it lives in or is brought to; null where the realm has several or none. */
  home: BossRoom | null;
  /** What is typed in `home` to bring it (`tip lid`); null for one that needs nothing. */
  say: string | null;
  /** Newest first, never empty. */
  events: BossEvent[];
}

/**
 * Where a boss stands. `alive`: seen, and not killed since. `down`: killed,
 * its regen time still running. `gone`: its room was empty when it was not on
 * a clock the client knew, so somebody else killed it. `up`: nothing says it
 * is down.
 */
export const BOSS_STANDINGS = ['alive', 'down', 'gone', 'up'] as const;
export type BossStanding = (typeof BOSS_STANDINGS)[number];

export interface BossReading {
  boss: Boss;
  standing: BossStanding;
  /**
   * `down`: when it is back. `gone`: the latest it can be back. `up`: when its
   * regen time ran out. Null for `alive`, and for one no kill was recorded of.
   */
  due: number | null;
  /** How much of the regen time has run, 0 to 1; 1 where nothing is counting. */
  share: number;
  killed: BossEvent | null;
  seen: BossEvent | null;
}

export function readBoss(boss: Boss, now: number): BossReading {
  const newest = (kind: BossEventKind): BossEvent | null =>
    boss.events.find((event) => event.kind === kind) ?? null;
  const [killed, seen, gone] = [newest('killed'), newest('seen'), newest('gone')];
  const read = { boss, killed, seen };
  const respawn = respawnOf(killed?.at ?? null, boss.regenHours, now);
  const [killedAt, seenAt, goneAt] = [killed?.at ?? 0, seen?.at ?? 0, gone?.at ?? 0];

  // A sighting older than the regen time says nothing: it can have died and come back since.
  if (seenAt > killedAt && seenAt > goneAt && now - seenAt < boss.regenHours * HOUR_MS) {
    return { ...read, standing: 'alive', due: null, share: 1 };
  }
  // Killed some time before the look, so back within one regen time of it.
  const absent = respawnOf(gone?.at ?? null, boss.regenHours, now);
  if (absent !== null && goneAt > killedAt && goneAt > seenAt && absent.due > now) {
    return { ...read, standing: 'gone', due: absent.due, share: absent.share };
  }
  if (respawn !== null && respawn.due > now) {
    return { ...read, standing: 'down', due: respawn.due, share: respawn.share };
  }
  return { ...read, standing: 'up', due: respawn?.due ?? null, share: 1 };
}

/** Every reading by its standing, each list in the order the card draws it. */
export function byStanding(readings: readonly BossReading[]): Record<BossStanding, BossReading[]> {
  const of = (standing: BossStanding): BossReading[] =>
    readings.filter((reading) => reading.standing === standing);
  const soonest = (a: BossReading, b: BossReading): number => (a.due ?? 0) - (b.due ?? 0);
  return {
    alive: of('alive').sort((a, b) => (b.seen?.at ?? 0) - (a.seen?.at ?? 0)),
    down: of('down').sort(soonest),
    gone: of('gone').sort(soonest),
    up: of('up').sort((a, b) => soonest(b, a))
  };
}

/** Where to walk for a boss: where it was seen if it is up, else its own room, else the last one. */
export function bossRoom(reading: BossReading): { room: RoomId | null; roomName: string | null } {
  const { boss, standing, seen } = reading;
  if (standing === 'alive' && seen !== null) return seen;
  return boss.home ?? boss.events.find((event) => event.roomName !== null) ?? NO_ROOM;
}

const NO_ROOM = { room: null, roomName: null };

/** A stored event, or false for anything this build cannot read. */
export function isBossEvent(value: unknown): value is BossEvent {
  if (typeof value !== 'object' || value === null) return false;
  const event = value as Partial<BossEvent>;
  const text = (field: unknown): boolean => field === null || typeof field === 'string';
  return (
    typeof event.at === 'number' &&
    Number.isFinite(event.at) &&
    (BOSS_EVENT_KINDS as readonly unknown[]).includes(event.kind) &&
    text(event.room) &&
    text(event.roomName) &&
    text(event.by)
  );
}
