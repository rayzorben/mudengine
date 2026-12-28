/**
 * Reading carried scrolls into the spellbook, one `read` at a time. The
 * server's own sentence is the answer rather than the pack holding one fewer:
 * two spells can share a name, and then the pack cannot tell which scroll
 * went. One refused because an item was already used this round is read again.
 * Silence past `answerMs` after the send is that scroll's refusal. The owner
 * says what the ending means. See `mudengine-automation` › *A gear trip
 * buys what the Gear card picked*.
 */
import { taken, type CommandQueue } from './CommandQueue';
import type { Block } from '../../shared/blocks';

export interface ScrollReadingAsk {
  scrolls: readonly string[];
  /** The coalescing key starts with it, so two owners never join. */
  key: string;
  /** Why each `read` is sent, as the trace says it. */
  reason: string;
  /** How long a sent `read` has to be answered. */
  answerMs: number;
  /** How long a `read` may wait in the queue, the player's half-typed line and a stun not counted. */
  expiresMs: number;
  /** The wait before a `read` refused for the round is sent again, and how many times it is. */
  againMs: number;
  againTries: number;
}

/**
 * `kept` are the scrolls refused, unanswered or never sent; `roundUsed` the
 * ones still refused for the round after every try, which can be read later.
 */
export interface ScrollReadingEnd {
  learned: string[];
  kept: string[];
  roundUsed: string[];
}

export interface ScrollReadingEvents {
  ended(end: ScrollReadingEnd): void;
  /** Refused because an item was already used this round; it is read again after the wait. */
  again(scroll: string): void;
}

interface Asked {
  ask: ScrollReadingAsk;
  index: number;
  sent: boolean;
  /** Times this scroll was sent again after a refusal for the round. */
  again: number;
  end: ScrollReadingEnd;
}

export class ScrollReading {
  private asked: Asked | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly queue: Pick<CommandQueue, 'offer' | 'cancel' | 'queued'>,
    private readonly events: ScrollReadingEvents,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** The first `read`; the owner calls it only once the last ask has ended. */
  start(ask: ScrollReadingAsk): void {
    this.read(ask, 0, { learned: [], kept: [], roundUsed: [] });
  }

  /** Put down without an ending: a `read` still queued is taken back. */
  cancel(): void {
    this.clear();
    const asked = this.asked;
    this.asked = null;
    if (asked !== null) this.takeBack(asked.ask);
  }

  onBlock(block: Block): void {
    const asked = this.asked;
    if (asked === null || !asked.sent) return;
    switch (block.type) {
      case 'user-reads-spell':
        this.answered(asked, 'learned');
        return;
      case 'user-reads-known':
      case 'user-reads-refused':
      case 'user-reads-blank':
        this.answered(asked, 'kept');
        return;
      case 'item-round-used':
        this.nextRound(asked);
        return;
      default:
        return;
    }
  }

  private read(ask: ScrollReadingAsk, index: number, end: ScrollReadingEnd): void {
    const scroll = ask.scrolls[index];
    if (scroll === undefined) {
      this.asked = null;
      this.events.ended(end);
      return;
    }
    const asked: Asked = { ask, index, sent: false, again: 0, end };
    this.asked = asked;
    this.send(asked);
  }

  /** The same scroll again once the round may have turned, or given up on past the tries. */
  private nextRound(asked: Asked): void {
    if (asked.again >= asked.ask.againTries) {
      this.answered(asked, 'roundUsed');
      return;
    }
    asked.again += 1;
    this.events.again(asked.ask.scrolls[asked.index]!);
    this.arm(asked.ask.againMs, () => this.send(asked));
  }

  private send(asked: Asked): void {
    const { ask } = asked;
    this.waitForSend(asked);
    const offered = this.queue.offer({
      command: `read ${ask.scrolls[asked.index]!}`,
      priority: 'probe',
      coalesceKey: keyOf(ask),
      expiresAt: this.now() + ask.expiresMs,
      reason: ask.reason,
      onSent: () => {
        if (this.asked !== asked) return;
        asked.sent = true;
        this.arm(ask.answerMs, () => this.answered(asked, 'kept'));
      },
      // Thrown away by a stun or a fumble and put back: it is waiting to go out again.
      onFumbled: () => {
        if (this.asked !== asked) return;
        asked.sent = false;
        this.waitForSend(asked);
      }
    });
    if (!taken(offered)) this.answered(asked, 'kept');
  }

  /** Until the queue sends it or drops it; the queue alone knows whether its expiry is running. */
  private waitForSend(asked: Asked): void {
    this.arm(asked.ask.expiresMs, () => {
      const ours = keyOf(asked.ask);
      if (this.queue.queued((intent) => intent.coalesceKey === ours)) this.waitForSend(asked);
      else this.answered(asked, 'kept');
    });
  }

  /** The scroll in flight is done with. One still queued is taken back, or the next would join it and be lost. */
  private answered(asked: Asked, as: keyof ScrollReadingEnd): void {
    this.clear();
    this.takeBack(asked.ask);
    asked.end[as].push(asked.ask.scrolls[asked.index]!);
    this.read(asked.ask, asked.index + 1, asked.end);
  }

  private takeBack(ask: ScrollReadingAsk): void {
    const ours = keyOf(ask);
    this.queue.cancel((intent) => intent.coalesceKey === ours);
  }

  /** One timer, for the scroll in flight; every change of scroll clears or replaces it. */
  private arm(ms: number, then: () => void): void {
    this.clear();
    this.timer = setTimeout(() => {
      this.timer = null;
      then();
    }, ms);
    this.timer.unref?.();
  }

  private clear(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

function keyOf(ask: ScrollReadingAsk): string {
  return `${ask.key}:read`;
}
