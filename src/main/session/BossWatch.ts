/**
 * The boss clock: for every loaded character, each boss it has killed is
 * warned about once, `tuning.view.bossWarnShare` of the way through its regen
 * time (user, 2026-12-14: about 1% before it is back). The warning is a fact
 * pushed to the windows (`Push.bossDue`), which raise the `boss-due` alert row
 * off it (`bossNotices`), and it is written to the activity log first.
 *
 * One clock for the app, since the kills are read in main and nothing is
 * sent to the realm: a character offline still has a boss coming back. A boss
 * with no kill on record is unknown and is never warned about. A warning whose
 * time passed while the client was closed is raised on the first pass, as long
 * as the boss is not back yet. What was warned is held in memory only, so a
 * restart or a reopened tab inside the warning window warns once more.
 * See `mudengine-ui` › `parts/console.md`.
 */
import type { BossWarning } from '../../shared/bossDue';
import type { SessionId } from '../../shared/ipc';
import type { KillsOf } from '../../shared/mapPiece';
import { respawnOf, warnAt } from '../../shared/respawn';
import { errorMessage } from '../../shared/values';
import { bossKey, realmBosses, type BossGraph, type RealmBoss } from '../world/bosses';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';

export interface BossWatchDeps<W extends BossGraph> {
  /** Every loaded character. */
  sessions(): readonly SessionId[];
  /** The character's realm; undefined with no realm data. */
  world(id: SessionId): W | undefined;
  /** When the character last killed each named monster (`killsFrom`). */
  kills(id: SessionId, world: W): KillsOf;
  publish(id: SessionId, warning: BossWarning): void;
  /** Written to the character's activity log before the push. */
  record(id: SessionId, text: string): void;
  /** A warning that could not be raised, or a pass that stopped: said to the player. */
  fault(id: SessionId | null, message: string): void;
  /** The clock; `Date.now` when omitted. */
  now?: () => number;
}

export class BossWatch<W extends BossGraph> {
  private timer: NodeJS.Timeout | null = null;
  private disposed = false;
  /** A pass still reading kills; the next waits rather than reading twice. */
  private checking: Promise<void> | null = null;
  /** Each realm's bosses, read once per graph. */
  private readonly bossesOf = new WeakMap<BossGraph, RealmBoss[]>();
  /** Per character, the kill each boss was last warned for, so one kill warns once. */
  private readonly warned = new Map<SessionId, Map<string, number>>();
  /** Per character, the newest warning, for a window attaching later. */
  private readonly newest = new Map<SessionId, BossWarning>();
  private readonly now: () => number;

  constructor(private readonly deps: BossWatchDeps<W>) {
    this.now = deps.now ?? (() => Date.now());
  }

  start(): void {
    if (this.timer !== null || this.disposed) return;
    this.timer = setInterval(() => void this.check(), tuning().bossClock.periodMs);
    // Never hold the process open for a clock nobody is watching.
    this.timer.unref?.();
    void this.check();
  }

  /** Stops the clock; a pass already reading kills raises nothing after it. */
  dispose(): void {
    this.disposed = true;
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** The newest warning for a character, or null before any. */
  last(id: SessionId): BossWarning | null {
    return this.newest.get(id) ?? null;
  }

  /** A character closed: what it was warned about goes with it. */
  forget(id: SessionId): void {
    this.warned.delete(id);
    this.newest.delete(id);
  }

  /**
   * One pass over every character; a pass still running is waited for, not
   * doubled. Never rejects: a pass that stops is said through `fault`.
   */
  check(): Promise<void> {
    this.checking ??= this.pass()
      .catch((error: unknown) =>
        this.deps.fault(null, t('notices.bossClock.passFailed', { error: errorMessage(error) }))
      )
      // `fault` threw: nothing is left to tell it through.
      .catch(() => undefined)
      .finally(() => {
        this.checking = null;
      });
    return this.checking;
  }

  private async pass(): Promise<void> {
    for (const id of this.deps.sessions()) {
      const world = this.deps.world(id);
      if (world === undefined) continue;
      const bosses = this.bossesIn(world);
      if (bosses.length === 0) continue;
      let kills: ReadonlyMap<string, number>;
      try {
        kills = await this.deps.kills(id, world)([...new Set(bosses.map((boss) => boss.name))]);
      } catch (error) {
        // One character's unreadable record does not stop the others' clocks.
        this.deps.record(id, `boss clock: kills unreadable: ${errorMessage(error)}`);
        continue;
      }
      // Read after the wait: the clock may have stopped, or the character closed, during it.
      if (this.disposed) return;
      if (!this.deps.sessions().includes(id)) continue;
      this.warn(id, bosses, kills);
    }
  }

  private warn(id: SessionId, bosses: readonly RealmBoss[], kills: ReadonlyMap<string, number>) {
    const now = this.now();
    const warnShare = tuning().view.bossWarnShare;
    const warned = this.warnedFor(id);
    for (const boss of bosses) {
      const killed = kills.get(boss.name);
      if (killed === undefined) continue;
      const key = bossKey(boss);
      if (warned.get(key) === killed) continue;
      const due = respawnOf(killed, boss.regenHours, now)?.due;
      if (due === undefined || now >= due || now < warnAt(killed, boss.regenHours, warnShare)) {
        continue;
      }
      warned.set(key, killed);
      const warning: BossWarning = {
        name: boss.name,
        rooms: [...boss.rooms],
        killed,
        due,
        at: now
      };
      try {
        this.deps.record(
          id,
          `boss due: ${boss.name} back at ${new Date(due).toISOString()}` +
            ` (killed ${new Date(killed).toISOString()}, ${boss.regenHours}h, rooms ${boss.rooms.join(' ')})`
        );
        this.newest.set(id, warning);
        this.deps.publish(id, warning);
      } catch (error) {
        this.deps.fault(
          id,
          t('notices.bossClock.failed', { name: boss.name, error: errorMessage(error) })
        );
      }
    }
  }

  private bossesIn(world: BossGraph): RealmBoss[] {
    const had = this.bossesOf.get(world);
    if (had) return had;
    const read = realmBosses(world);
    this.bossesOf.set(world, read);
    return read;
  }

  private warnedFor(id: SessionId): Map<string, number> {
    const had = this.warned.get(id);
    if (had) return had;
    const fresh = new Map<string, number>();
    this.warned.set(id, fresh);
    return fresh;
  }
}
