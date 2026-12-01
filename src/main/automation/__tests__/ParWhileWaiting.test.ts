import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { ParWhileWaiting } from '../ParWhileWaiting';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { DEFAULT_INTERNAL } from '../../../shared/internal';

const PAR = DEFAULT_CONFIG.automation.onPartyChange;
const EVERY = DEFAULT_INTERNAL.tuning.remotes.parWhileWaitingMs;

/*
 * Rayzor leading Yang on MajorBBS, 2026-12-01: Yang read 57/83 from four blows
 * while standing at 80/83, and with both resting at full no status line came
 * and no party list was asked for.
 */
describe('the party list while the party is stopped for a bar', () => {
  let sent: string[];
  let queue: CommandQueue;
  let stopped: boolean;
  let enabled: boolean;
  let par: ParWhileWaiting;
  const config = (): AutomationConfig => ({
    ...DEFAULT_CONFIG.automation,
    enabled,
    pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
  });
  /** `ms` on, each send answered with its prompt, as the server does. */
  const pass = (ms: number): void => {
    vi.advanceTimersByTime(ms);
    for (const _ of sent) queue.notePrompt();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    stopped = false;
    enabled = true;
    queue = new CommandQueue(config(), { send: (command) => sent.push(command) });
    par = new ParWhileWaiting(queue, config, () => stopped);
  });
  afterEach(() => {
    par.reset();
    queue.dispose();
    vi.useRealTimers();
  });

  it('asks when the stop begins, and again each period with no state arriving', () => {
    stopped = true;
    par.check();
    pass(500);
    expect(sent).toEqual([PAR]);
    // Nothing is printed while a party rests at full: the clock is its own.
    pass(EVERY);
    expect(sent).toEqual([PAR, PAR]);
    pass(EVERY);
    expect(sent).toEqual([PAR, PAR, PAR]);
  });

  it('asks once a period however many states arrive', () => {
    stopped = true;
    par.check();
    pass(500);
    for (let state = 0; state < 5; state += 1) {
      par.check();
      pass(1000);
    }
    expect(sent).toEqual([PAR]);
    pass(EVERY);
    expect(sent).toEqual([PAR, PAR]);
  });

  it('stops asking once the stop is over', () => {
    stopped = true;
    par.check();
    pass(500);
    expect(sent).toEqual([PAR]);
    // The party list answered and the bar is over the line.
    stopped = false;
    par.check();
    pass(EVERY * 3);
    expect(sent).toEqual([PAR]);
  });

  it('stops asking when the stop is over by the time its own clock comes round', () => {
    stopped = true;
    par.check();
    pass(500);
    stopped = false;
    pass(EVERY * 3);
    expect(sent).toEqual([PAR]);
  });

  it('asks nothing after a reset', () => {
    stopped = true;
    par.check();
    pass(500);
    par.reset();
    pass(EVERY * 3);
    expect(sent).toEqual([PAR]);
  });

  // The first case sends with the switch on: the positive control.
  it('sends nothing with automation off', () => {
    enabled = false;
    stopped = true;
    par.check();
    pass(EVERY * 3);
    expect(sent).toEqual([]);
  });
});
