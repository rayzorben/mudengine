import path from 'node:path';

import { BOSSES_VERSION, isBossEvent, type BossEvent } from '../../shared/bosses';
import { errorMessage, HOUR_MS } from '../../shared/values';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { DeferredFile } from './DeferredFile';
import { readRecordFile } from './recordFile';

/** One boss's row in the file. */
interface BossRow {
  name: string;
  events: BossEvent[];
}

interface BossFile {
  version: typeof BOSSES_VERSION;
  /** The realm these were seen in; a file for another realm is kept and ignored. */
  realm: string;
  bosses: BossRow[];
}

/**
 * When each boss of one realm was seen, killed or found gone, on disk at
 * `memory/bosses-<key>.json`, kept like `FloorBook`: a boss is down for every
 * character once one has killed it. The newest `world.bossEventsKept` events
 * a boss, newest first.
 */
export class BossBook {
  private readonly rows = new Map<string, BossEvent[]>();
  private readonly disk: DeferredFile;
  private revised = 0;

  constructor(
    file: string,
    private readonly realm: string,
    private readonly onError?: (message: string) => void
  ) {
    this.disk = new DeferredFile(
      file,
      (): BossFile => ({
        version: BOSSES_VERSION,
        realm,
        bosses: [...this.rows].map(([name, events]) => ({ name, events }))
      }),
      (error) =>
        this.onError?.(
          t('notices.world.bosses.saveError', {
            fileName: path.basename(file),
            message: errorMessage(error)
          })
        )
    );
    this.load();
  }

  /** Steps on every change, so a reader can tell whether what it holds is current. */
  get revision(): number {
    return this.revised;
  }

  /** What is on record of one boss, newest first; empty for one never met. */
  of(name: string): readonly BossEvent[] {
    return this.rows.get(name) ?? [];
  }

  /**
   * It is in the room. Called on every character push: the same sighting going
   * on moves its time, once every `world.bossSeenRefreshMs`. True when it is a
   * new sighting. One within `world.bossFellMs` of its death there is the room
   * as it was before it fell. Compared with the last event of its own room:
   * two characters can each stand with one of the name in rooms of their own.
   */
  seen(name: string, event: BossEvent): boolean {
    const { bossSeenRefreshMs, bossSameSightingMs, bossFellMs } = tuning().world;
    const events = this.of(name);
    const index = events.findIndex((kept) => sameRoom(kept, event));
    const last = events[index];
    const since = last === undefined ? Infinity : event.at - last.at;
    if (last?.kind === 'killed' && since < bossFellMs) return false;
    if (last?.kind === 'seen' && since < bossSameSightingMs) {
      if (since >= bossSeenRefreshMs) this.keep(name, events.with(index, event));
      return false;
    }
    this.keep(name, [event, ...events]);
    return true;
  }

  /**
   * It died. True when it is a new kill. One kill is told several times: by
   * the line it dies with, by the fight once it is settled, by each character
   * of a party, and by the fight log's total with no room. Two inside half its
   * regen time are therefore one, at the earliest time told, with the room and
   * the killer from whichever has them. A sighting timed after the blow was
   * the room before it fell.
   */
  killed(name: string, event: BossEvent, regenHours: number): boolean {
    const events = this.of(name);
    const index = events.findIndex(
      (kept) =>
        kept.kind === 'killed' &&
        sameRoom(kept, event) &&
        Math.abs(kept.at - event.at) < (regenHours * HOUR_MS) / 2
    );
    const known = events[index];
    if (known === undefined) {
      this.keep(name, [...events.map((kept) => beforeItFell(kept, event)), event]);
      return true;
    }
    const at = Math.min(known.at, event.at);
    const { room, roomName } = known.room === null ? event : known;
    const by = known.by ?? event.by;
    if (at !== known.at || room !== known.room || by !== known.by) {
      this.keep(name, events.with(index, { ...known, at, room, roomName, by }));
    }
    return false;
  }

  /**
   * Its room was empty when a character walked in. True when it is new: an
   * empty room again, inside the regen time of the last look, is the same
   * death; past it, the boss came back and died in between.
   */
  gone(name: string, event: BossEvent, regenHours: number): boolean {
    const last = this.of(name)[0];
    if (last?.kind === 'gone' && event.at - last.at < regenHours * HOUR_MS) return false;
    this.keep(name, [event, ...this.of(name)]);
    return true;
  }

  /** Writes anything outstanding. Safe to call twice. */
  close(): void {
    this.disk.close();
  }

  private keep(name: string, events: readonly BossEvent[]): void {
    const newest = [...events].sort((a, b) => b.at - a.at);
    const kept = newest.slice(0, tuning().world.bossEventsKept);
    // The countdown is read off the last kill, so sightings never push it out.
    const killed = newest.find((event) => event.kind === 'killed');
    if (killed !== undefined && !kept.includes(killed)) kept.splice(-1, 1, killed);
    this.rows.set(name, kept);
    this.revised += 1;
    this.disk.schedule();
  }

  private load(): void {
    const rows = readRecordFile(
      this.disk.file,
      this.realm,
      {
        version: BOSSES_VERSION,
        field: 'bosses',
        rows: (rows) => rows.map(asRow).filter((row) => row !== null),
        invalid: (fileName) => t('notices.world.bosses.invalidFile', { fileName }),
        readError: (fileName, message) => t('notices.world.bosses.readError', { fileName, message })
      },
      this.onError
    );
    for (const row of rows) this.rows.set(row.name, row.events);
  }
}

/** Whether two events can be of one room; one with no room can be of any. */
function sameRoom(a: BossEvent, b: BossEvent): boolean {
  return a.room === null || b.room === null || a.room === b.room;
}

/** A sighting just after a boss's death, put back before it. */
function beforeItFell(kept: BossEvent, death: BossEvent): BossEvent {
  const since = kept.at - death.at;
  const stale =
    kept.kind === 'seen' &&
    sameRoom(kept, death) &&
    since >= 0 &&
    since < tuning().world.bossFellMs;
  return stale ? { ...kept, at: death.at - 1 } : kept;
}

/** A row this build cannot read is skipped, and so is an event; neither costs the file. */
function asRow(value: unknown): BossRow | null {
  if (typeof value !== 'object' || value === null) return null;
  const { name, events } = value as Partial<Record<keyof BossRow, unknown>>;
  if (typeof name !== 'string' || !Array.isArray(events)) return null;
  const read = events.filter(isBossEvent).sort((a, b) => b.at - a.at);
  return read.length === 0 ? null : { name, events: read };
}
