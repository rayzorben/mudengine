import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { ScrollReading, type ScrollReadingEnd } from '../ScrollReading';
import { domainOf, type Block, type BlockType } from '../../../shared/blocks';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};
const ASK = {
  scrolls: ['scroll of bless', 'scroll of curse'],
  key: 'gear',
  reason: 'reading',
  answerMs: 8000,
  expiresMs: 6000,
  againMs: 1000,
  againTries: 2
};

function answer(type: BlockType): Block {
  return {
    seq: 1,
    at: Date.now(),
    type,
    domain: domainOf(type),
    groups: {},
    text: '',
    terminator: 'newline',
    confidence: 0.8
  };
}

let sent: string[];
let ends: ScrollReadingEnd[];
let again: string[];
let queue: CommandQueue;
let reading: ScrollReading;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  ends = [];
  again = [];
  queue = new CommandQueue(automation, { send: (command) => sent.push(command) });
  reading = new ScrollReading(queue, {
    ended: (end) => ends.push(end),
    again: (scroll) => again.push(scroll)
  });
});

afterEach(() => {
  reading.cancel();
  queue.dispose();
  vi.useRealTimers();
});

const settle = (): void => void vi.advanceTimersByTime(100);

describe('reading scrolls', () => {
  it('sends the next only once the last is answered', () => {
    reading.start(ASK);
    settle();
    expect(sent).toEqual(['read scroll of bless']);
    reading.onBlock(answer('user-reads-spell'));
    settle();
    expect(sent).toEqual(['read scroll of bless', 'read scroll of curse']);
    reading.onBlock(answer('user-reads-known'));
    expect(ends).toEqual([
      { learned: ['scroll of bless'], kept: ['scroll of curse'], roundUsed: [] }
    ]);
  });

  /* The queue's expiry stands still under a half-typed line, so the wait must too. */
  it('waits out a half-typed line longer than its expiry and loses no scroll', () => {
    queue.noteTyping(true);
    reading.start(ASK);
    vi.advanceTimersByTime(ASK.expiresMs * 2);
    expect(sent).toEqual([]);
    expect(ends).toEqual([]);

    queue.noteTyping(false);
    settle();
    expect(sent).toEqual(['read scroll of bless']);
    reading.onBlock(answer('user-reads-spell'));
    settle();
    expect(sent).toEqual(['read scroll of bless', 'read scroll of curse']);
    reading.onBlock(answer('user-reads-spell'));
    expect(ends).toEqual([{ learned: ASK.scrolls, kept: [], roundUsed: [] }]);
  });

  /* rayzor_cleric, 2026-12-28: five of 21 scrolls were refused this way and never read. */
  it('reads one again where an item was already used this round, up to its tries', () => {
    reading.start(ASK);
    settle();
    reading.onBlock(answer('item-round-used'));
    settle();
    expect(sent).toEqual(['read scroll of bless']);
    vi.advanceTimersByTime(ASK.againMs);
    expect(sent).toEqual(['read scroll of bless', 'read scroll of bless']);
    reading.onBlock(answer('user-reads-spell'));
    settle();
    expect(sent.at(-1)).toBe('read scroll of curse');

    for (let time = 0; time < ASK.againTries; time += 1) {
      reading.onBlock(answer('item-round-used'));
      vi.advanceTimersByTime(ASK.againMs + 100);
    }
    expect(ends).toEqual([]);
    reading.onBlock(answer('item-round-used'));
    expect(ends).toEqual([
      { learned: ['scroll of bless'], kept: [], roundUsed: ['scroll of curse'] }
    ]);
    expect(again).toEqual(['scroll of bless', 'scroll of curse', 'scroll of curse']);
  });

  /* The refusal names no item, so it can be the player's own `read` that was refused. */
  it('takes the answer that comes while it waits to read one again', () => {
    reading.start(ASK);
    settle();
    reading.onBlock(answer('item-round-used'));
    reading.onBlock(answer('user-reads-spell'));
    vi.advanceTimersByTime(ASK.againMs * 2);
    expect(sent).toEqual(['read scroll of bless', 'read scroll of curse']);
  });

  it('waits for the resend of one a stun threw away', () => {
    reading.start(ASK);
    settle();
    expect(queue.resendLast('read scroll of bless', true)).toBe(true);
    vi.advanceTimersByTime(ASK.answerMs + 1000);
    expect(ends).toEqual([]);
    expect(sent).not.toContain('read scroll of curse');

    vi.advanceTimersByTime(20_000 - ASK.answerMs);
    expect(sent.filter((command) => command === 'read scroll of bless')).toHaveLength(2);
    reading.onBlock(answer('user-reads-spell'));
    settle();
    expect(sent.at(-1)).toBe('read scroll of curse');
  });
});
