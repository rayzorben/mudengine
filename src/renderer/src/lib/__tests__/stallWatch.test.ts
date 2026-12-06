import { describe, expect, it } from 'vitest';

import { STALL_TICK_MS, StallWatch } from '../stallWatch';

/*
 * Firefox has no long-task observer, so a tab there reported `longTasks: 0`
 * in the minute it was sent 29 MB (2026-12-06). A timer running late says the
 * same thing in every browser.
 */
function watch(): { stalls: StallWatch; at(ms: number): void; front(on: boolean): void } {
  let now = 0;
  let inFront = true;
  const stalls = new StallWatch(
    () => now,
    () => inFront
  );
  return {
    stalls,
    at: (ms) => {
      now = ms;
      stalls.tick();
    },
    front: (on) => {
      inFront = on;
      stalls.outOfSight();
    }
  };
}

describe('the stall watch', () => {
  it('counts nothing while the timer fires when it is due', () => {
    const { stalls, at } = watch();
    for (let tick = 0; tick <= 20; tick += 1) at(tick * STALL_TICK_MS);
    expect(stalls.take()).toEqual({ stalls: 0, stallMs: 0, longestStallMs: 0 });
  });

  it('counts each tick 50 ms late or more, by how late it was', () => {
    const { stalls, at } = watch();
    at(0);
    at(50);
    // Due at 100: the thread was held 300 ms.
    at(400);
    at(450);
    // Due at 500, 49 ms late: under the threshold.
    at(549);
    // Due at 599, 80 ms late.
    at(679);
    expect(stalls.take()).toEqual({ stalls: 2, stallMs: 380, longestStallMs: 300 });
  });

  it('starts over after a take', () => {
    const { stalls, at } = watch();
    at(0);
    at(500);
    expect(stalls.take().stalls).toBe(1);
    at(550);
    expect(stalls.take()).toEqual({ stalls: 0, stallMs: 0, longestStallMs: 0 });
  });

  it('does not judge the ticks of a tab out of sight, or the first after it is back', () => {
    const { stalls, at, front } = watch();
    at(0);
    front(false);
    // Held back to a second by the browser, then to a minute.
    at(1000);
    at(61_000);
    front(true);
    at(61_050);
    at(61_100);
    expect(stalls.take().stalls).toBe(0);
    // The control: back in front, a late tick counts again.
    at(61_400);
    expect(stalls.take()).toEqual({ stalls: 1, stallMs: 250, longestStallMs: 250 });
  });

  it('does not judge a tick that arrives before the word that the tab is back', () => {
    let now = 0;
    let inFront = true;
    const stalls = new StallWatch(
      () => now,
      () => inFront
    );
    stalls.tick();
    // Frozen with no tick and no event, as a phone's tab is in the background.
    inFront = false;
    now = 30_000;
    stalls.tick();
    inFront = true;
    now = 30_050;
    stalls.tick();
    expect(stalls.take().stalls).toBe(0);
  });
});
