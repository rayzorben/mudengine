/**
 * The bosses the server said this character cannot fight yet. On a realm with
 * personal monster spawns a boss kill flags the character for the boss's regen
 * time, and an attack on a monster of that type answers `You cannot engage
 * the <monster> again so soon! (42m remaining)` and opens no fight, so the
 * same attack sent again earns the same line (the realm's handoff to client
 * developers, 2026-12-06, section 3; no capture until 2026-12-20).
 *
 * The room's `(Petrified)` tag is what keeps a flagged monster from being
 * chosen (`canBeFought`). This holds what the tag has not said yet: a flag
 * that began since the room was last shown. Kept for the session, as the
 * server states the flag again whenever it matters.
 */
import type { TimeLeft } from '../../shared/timeLeft';
import { mobKey } from '../../shared/world';

export class BossFlags {
  /** When each monster's flag is surely over, by `mobKey`. */
  private readonly until = new Map<string, number>();

  /** The server stated `left` on `target`'s flag at `now`. The time is rounded down, so its high end is kept. */
  heard(target: string, left: TimeLeft, now: number): void {
    this.until.set(mobKey(target), now + left.under * 1000);
  }

  /** Whether `target` is still flagged at `now`, as far as the server has said. */
  flagged(target: string, now: number): boolean {
    const until = this.until.get(mobKey(target));
    if (until === undefined) return false;
    if (now < until) return true;
    this.until.delete(mobKey(target));
    return false;
  }

  reset(): void {
    this.until.clear();
  }
}
