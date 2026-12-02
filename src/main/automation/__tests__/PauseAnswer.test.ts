import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PauseAnswer, PAUSE_KEY } from '../PauseAnswer';
import type { Intent, Offered } from '../CommandQueue';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { Block, BlockType } from '../../../shared/blocks';

const block = (type: BlockType, text: string): Block =>
  ({ type, text, raw: text, confidence: 1, terminator: 'flush' }) as unknown as Block;

const PAUSED = block('output-paused', 'Hit any key to continue...');
const MENU = block('prompt-menu', '[MAJORMUD]: ');
const RETRY = DEFAULT_INTERNAL.tuning.queue.pauseRetryMs;

/* yangmajor, 2026-11-28: an @do held a minute and a half behind the BBS's pause. */
describe('pressing Enter for the BBS pause', () => {
  let offered: Intent[];
  let answer: Offered;
  let pause: PauseAnswer;

  beforeEach(() => {
    vi.useFakeTimers();
    offered = [];
    answer = 'queued';
    pause = new PauseAnswer({
      offer: (intent) => {
        offered.push(intent);
        return answer;
      }
    });
  });

  afterEach(() => {
    pause.reset();
    vi.useRealTimers();
  });

  it('offers a bare Enter ahead of everything, with automation off too', () => {
    pause.onBlock(PAUSED, true);
    expect(offered.map((intent) => [intent.command, intent.priority, intent.coalesceKey])).toEqual([
      ['', 'emergency', PAUSE_KEY]
    ]);
    expect(offered[0]!.keepsLink).toBe(true);
    expect(offered[0]!.stillWanted?.()).toBe(true);
  });

  /* yangmajor, 2026-12-02 03:38:17: the pause under the hang penalty's notice, before the first status line. */
  it('offers it as the login answers go after the menu, where the queue takes nothing else', () => {
    pause.onBlock(MENU, false);
    pause.onBlock(PAUSED, false);
    expect(offered.map((intent) => [intent.command, intent.priority])).toEqual([['', 'user']]);
    expect(offered[0]!.keepsLink).toBe(true);
  });

  it('offers nothing before the menu, where an Enter could reach the password prompt', () => {
    pause.onBlock(PAUSED, false);
    vi.advanceTimersByTime(RETRY * 2);
    expect(offered).toEqual([]);
    pause.onBlock(MENU, false);
    pause.reset();
    pause.onBlock(PAUSED, false);
    expect(offered).toEqual([]);
  });

  it('drops the Enter once anything else arrives, since something else let the game go on', () => {
    pause.onBlock(PAUSED, true);
    const [enter] = offered;
    pause.onBlock(block('room-name', 'Oak Street'), true);
    expect(enter!.stillWanted?.()).toBe(false);
  });

  it('offers nothing for any other line', () => {
    pause.onBlock(block('unknown', 'Hit any key to continue..t'), true);
    expect(offered).toEqual([]);
  });

  it('forgets a pause on reset', () => {
    pause.onBlock(PAUSED, true);
    pause.reset();
    expect(offered[0]!.stillWanted?.()).toBe(false);
    vi.advanceTimersByTime(RETRY * 2);
    expect(offered).toHaveLength(1);
  });

  it('sends Enter again each time the pause has stood in silence', () => {
    pause.onBlock(MENU, false);
    pause.onBlock(PAUSED, false);
    vi.advanceTimersByTime(RETRY - 1);
    expect(offered).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(offered).toHaveLength(2);
    vi.advanceTimersByTime(RETRY);
    expect(offered).toHaveLength(3);
    expect(offered[2]!.stillWanted?.()).toBe(true);
  });

  it('sends no more once a line has arrived', () => {
    pause.onBlock(PAUSED, true);
    vi.advanceTimersByTime(RETRY);
    expect(offered).toHaveLength(2);
    pause.onBlock(block('status-line', '[HP=83/83,MA=71/71]:'), true);
    vi.advanceTimersByTime(RETRY * 3);
    expect(offered).toHaveLength(2);
  });

  it('stops when the socket has closed, since no line will come to end it', () => {
    pause.onBlock(PAUSED, true);
    answer = 'offline';
    vi.advanceTimersByTime(RETRY);
    expect(offered).toHaveLength(2);
    vi.advanceTimersByTime(RETRY * 3);
    expect(offered).toHaveLength(2);
  });
});
