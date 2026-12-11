import fs from 'node:fs';

import { afterEach, describe, expect, it } from 'vitest';

import { WalkClock } from '../clock';

/** Holds the thread, as a route plan on main does. */
function hold(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until);
}

describe('WalkClock', () => {
  const clock = new WalkClock();
  afterEach(() => clock.clear());

  it("judges a step's deadline after the input that waited behind a held thread (yang, 2026-12-11)", async () => {
    const order: string[] = [];
    const both = new Promise<void>((resolve) => {
      const done = (what: string): void => {
        order.push(what);
        if (order.length === 2) resolve();
      };
      clock.afterStep(5, () => done('deadline'));
      // Input that arrives while the thread is held: its callback waits for the poll phase.
      fs.stat(__filename, () => done('read'));
    });
    hold(200);
    await both;
    expect(order).toEqual(['read', 'deadline']);
  });

  it('runs nothing for a deadline the waiting input put down', async () => {
    let ran = false;
    const read = new Promise<void>((resolve) => {
      clock.afterStep(5, () => {
        ran = true;
      });
      fs.stat(__filename, () => {
        clock.clear();
        resolve();
      });
    });
    hold(200);
    await read;
    // Positive control: a deadline armed now does run, a turn after the one put down would have.
    await new Promise<void>((resolve) => clock.afterStep(5, resolve));
    expect(ran).toBe(false);
  });
});
