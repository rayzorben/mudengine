/**
 * Enter for the BBS's `Hit any key to continue...` (`output-paused`).
 * The server sends nothing more until a key comes, so a follower that types
 * nothing heard an `@do` a minute and a half late (yangmajor, 2026-11-28).
 * The key is eaten, so it goes ahead of everything (`emergency`) and with
 * automation off as the keep-alive does: it serves the connection. Between the
 * realm's menu and the first status line the queue takes only `user`, so it
 * goes at `user` there: yangmajor sat at the pause under the hang penalty's
 * notice for nine and a half minutes (2026-12-02). Dropped if any other line
 * arrives first, which means
 * something else released it, and sent again every `tuning.queue.pauseRetryMs`
 * while nothing arrives.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import type { CommandQueue } from './CommandQueue';

export const PAUSE_KEY = 'session:pause';

export class PauseAnswer {
  /** Paused, and nothing has come since. */
  private paused = false;
  private inRealm = false;
  /**
   * The realm's menu has been drawn on this connection, so the account's
   * prompts are behind it. Before that a second Enter could reach the password
   * prompt as an empty password, and the login's own rows answer a pager there.
   */
  private pastMenu = false;
  private again: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly queue: Pick<CommandQueue, 'offer'>) {}

  /** Every block, before the realm and in it. */
  onBlock(block: Block, inRealm: boolean): void {
    if (block.type === 'prompt-menu') this.pastMenu = true;
    this.paused = block.type === 'output-paused' && (inRealm || this.pastMenu);
    this.stopAsking();
    if (!this.paused) return;
    this.inRealm = inRealm;
    this.again = setInterval(() => this.press(), tuning().queue.pauseRetryMs);
    this.press();
  }

  reset(): void {
    this.pastMenu = false;
    this.release();
  }

  private release(): void {
    this.paused = false;
    this.stopAsking();
  }

  private press(): void {
    const offered = this.queue.offer({
      command: '',
      priority: this.inRealm ? 'emergency' : 'user',
      coalesceKey: PAUSE_KEY,
      keepsLink: true,
      stillWanted: () => this.paused,
      reason: t('automation.routines.reasonPause'),
      decision: 'output-pause'
    });
    // A closed socket has no pause to answer, and no line will come to say so.
    if (offered === 'offline') this.release();
  }

  private stopAsking(): void {
    if (this.again !== null) clearInterval(this.again);
    this.again = null;
  }
}
