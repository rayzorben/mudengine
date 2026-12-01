/**
 * `par` on a clock while this leader's lap or route is stopped for a member's
 * bar (2026-12-01, Rayzor leading Yang on MajorBBS): between party lists a
 * member's bar only falls, since a blow on them prints its damage while their
 * own heal (`Yang casts minor healing on Yang!`) and their resting tick print
 * nothing this character can read. Yang read 57/83 from four blows while
 * standing at 80/83, the lap stopped for his rest, and with both sitting full
 * nothing was printed and nothing asked: 40 stops in half an hour. The party
 * list is asked for when the stop begins and every
 * `tuning.remotes.parWhileWaitingMs` while it holds, whatever
 * `party.parSeconds` says, under the same key as every other `par`. It keeps
 * its own timer, because a party resting at full prints no status line to be
 * called from. See `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { AutomationConfig } from '../../shared/config';
import type { CommandQueue } from './CommandQueue';
import { partyListingIntent } from './PartyListing';

export class ParWhileWaiting {
  private askedAt: number | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly queue: Pick<CommandQueue, 'enqueue'>,
    private readonly config: () => AutomationConfig,
    /** Whether the lap or route is stopped for a member's bar (`PartyWait.holdingForABar`). */
    private readonly holdingForABar: () => boolean,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** On every state once the waits are read from it, and on this clock's own timer. */
  check(): void {
    this.disarm();
    if (!this.holdingForABar()) return;
    const every = tuning().remotes.parWhileWaitingMs;
    const left = this.askedAt === null ? 0 : every - (this.now() - this.askedAt);
    if (left <= 0) this.ask();
    this.timer = setTimeout(() => this.check(), left <= 0 ? every : left);
    this.timer.unref?.();
  }

  /** On connect, and when the session ends: no clock outlives its session. */
  reset(): void {
    this.askedAt = null;
    this.disarm();
  }

  private ask(): void {
    // Stamped even where nothing goes, so a queue that refuses is asked again a period on.
    this.askedAt = this.now();
    const config = this.config();
    if (!config.enabled) return;
    this.queue.enqueue({
      ...partyListingIntent(config, 'party-listing-wait'),
      reason: t('automation.party.reasonParWhileWaiting')
    });
  }

  private disarm(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
