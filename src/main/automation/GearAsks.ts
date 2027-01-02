/**
 * The `wear` and `remove` commands sent and not yet answered. A sent command
 * waits out `blessRetryMs` before it goes again, so one the server swallowed
 * is not resent on every line, and the wait ends when the pack shows its
 * answer. Cretin's `wear bone charm` went twice inside a second and the second
 * was answered `You do not have bone charm left unequipped.`, 311 times in
 * one session (`2026-12-05_05-13-36_cretin.log`). See `mudengine-automation`
 * › `parts/gear.md` › *The kit is a set of sets, chosen by what is happening*.
 */
import { tuning } from '../app/tuning';
import type { CarriedItem } from '../../shared/character';
import { equipAnswered } from '../../shared/gear';

export class GearAsks {
  /** When each unanswered command was last sent. */
  private readonly at = new Map<string, number>();

  /** Forgets each command the pack now shows answered. */
  settle(items: readonly CarriedItem[]): void {
    for (const command of [...this.at.keys()]) {
      if (equipAnswered(command, items)) this.at.delete(command);
    }
  }

  /** Whether `command` was sent inside the floor and is still unanswered. */
  waiting(command: string, now: number): boolean {
    const last = this.at.get(command);
    return last !== undefined && now - last < tuning().spells.blessRetryMs;
  }

  /** Every command sent inside the floor and still unanswered. */
  unanswered(now: number): string[] {
    return [...this.at.keys()].filter((command) => this.waiting(command, now));
  }

  /** `command` reached the wire at `now`. */
  sent(command: string, now: number): void {
    this.at.set(command, now);
  }

  /** Each of `commands` may go again at once: a put-back with no answer is sent past its own floor (`HandsBack`). */
  forget(commands: readonly string[]): void {
    for (const command of commands) this.at.delete(command);
  }

  clear(): void {
    this.at.clear();
  }
}
