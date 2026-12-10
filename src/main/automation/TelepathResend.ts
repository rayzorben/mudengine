/**
 * A remote telepath the server refused, sent again (2026-12-05). MajorBBS
 * answers `--- Telepath Not Sent ---` to a telepath that lands in a burst or
 * while its player walks in: a party join sends five to nine, and the
 * `{mudengine …}` answer to `@version` was refused in most of Yang's and
 * Rayzor's sessions, so neither knew the other ran this client and Yang never
 * asked for a light. Only remote traffic (`isRemoteTalk`) goes again, after
 * `tuning.remotes.refusedAgainMs`, at most `refusedTries` times; a player's
 * own words are theirs to send again. Composed by `Remotes`.
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import type { NoticeSink } from '../../shared/decisionSettings';
import { playerKey } from '../../shared/players';
import { isRemoteTalk } from '../../shared/remotes';
import type { CommandQueue } from './CommandQueue';
import type { SessionModule } from './Module';

export interface TelepathResendEvents {
  /** Whether `body` may go again now: the master switch, or an answer heard with it off. */
  sendsAgain(body: string): boolean;
  notice?: NoticeSink;
}

/** One refused telepath: to whom as typed, what, and how many times it has gone again. */
interface Refused {
  who: string;
  body: string;
  tries: number;
}

export class TelepathResend implements SessionModule {
  /** By recipient and body; gone once a receipt confirms it or it is given up. */
  private readonly refused = new Map<string, Refused>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly queue: Pick<CommandQueue, 'enqueue'>,
    private readonly events: TelepathResendEvents
  ) {}

  onBlock(block: Block): void {
    const who = block.groups['player'];
    const body = block.groups['sent'];
    if (who === undefined || body === undefined) return;
    if (block.type === 'conversation-telepath') {
      this.delivered(who, body);
      return;
    }
    if (block.type !== 'telepath-refused' || !isRemoteTalk(body)) return;
    const key = keyOf(who, body);
    const tries = this.refused.get(key)?.tries ?? 0;
    const { refusedAgainMs, refusedTries } = tuning().remotes;
    if (tries >= refusedTries) {
      this.refused.delete(key);
      this.events.notice?.(t('automation.remotes.telepathRefusedGaveUp', { who, body, tries }));
      return;
    }
    const entry = { who, body, tries: tries + 1 };
    this.refused.set(key, entry);
    this.events.notice?.(
      t('automation.remotes.telepathRefused', { who, body, seconds: refusedAgainMs / 1000 })
    );
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.resend(key, entry);
    }, refusedAgainMs);
    this.timers.add(timer);
  }

  reset(): void {
    this.dispose();
    this.refused.clear();
  }

  dispose(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  private resend(key: string, entry: Refused): void {
    if (this.refused.get(key) !== entry) return;
    const { who, body } = entry;
    if (!this.events.sendsAgain(body)) {
      this.refused.delete(key);
      this.events.notice?.(t('automation.remotes.telepathRefusedHeld', { who, body }));
      return;
    }
    const taken = this.queue.enqueue({
      command: `/${who} ${body}`,
      priority: 'user',
      reason: t('automation.remotes.reasonSendingAgain', { who, body })
    });
    // The queue records its own refusal; a later refusal of this one starts counting afresh.
    if (!taken) this.refused.delete(key);
  }

  /** `--- Telepath Sent to Rayzor ---` bound to `body`: the server resolved the name typed by prefix. */
  private delivered(to: string, body: string): void {
    const resolved = playerKey(to);
    for (const [key, entry] of this.refused) {
      if (entry.body === body && resolved.startsWith(playerKey(entry.who))) {
        this.refused.delete(key);
      }
    }
  }
}

function keyOf(who: string, body: string): string {
  return `${playerKey(who)}\n${body}`;
}
