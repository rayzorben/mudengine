/**
 * Enter for the BBS's `Hit any key to continue...` in the realm (`output-paused`).
 * The server sends nothing more until a key comes, so a follower that types
 * nothing heard an `@do` a minute and a half late (yangmajor, 2026-11-28).
 * The key is eaten, so it goes ahead of everything (`emergency`) and with
 * automation off as the keep-alive does: it serves the connection. Dropped if
 * any other line arrives first, which means something else released it.
 */
import { t } from '../app/i18n';
import type { Block } from '../../shared/blocks';
import type { CommandQueue } from './CommandQueue';

export const PAUSE_KEY = 'session:pause';

export class PauseAnswer {
  /** Paused, and nothing has come since. */
  private paused = false;

  constructor(private readonly queue: Pick<CommandQueue, 'offer'>) {}

  /** Every block, in the realm. */
  onBlock(block: Block): void {
    this.paused = block.type === 'output-paused';
    if (!this.paused) return;
    this.queue.offer({
      command: '',
      priority: 'emergency',
      coalesceKey: PAUSE_KEY,
      keepsLink: true,
      stillWanted: () => this.paused,
      reason: t('automation.routines.reasonPause'),
      decision: 'output-pause'
    });
  }

  reset(): void {
    this.paused = false;
  }
}
