import { afterEach, describe, expect, it, vi } from 'vitest';

import { mainCollections } from '../mainCollections';
import type { CollectionsPort } from '../../../shared/profiler';

let port: CollectionsPort | null = null;

afterEach(() => {
  port?.stop();
  port = null;
});

/** Allocates enough short-lived arrays that the young generation is collected more than once. */
function churn(): number {
  let kept = 0;
  for (let round = 0; round < 200; round += 1) {
    kept += Array.from({ length: 20_000 }, (_, index) => [index]).length;
  }
  return kept;
}

describe('mainCollections', () => {
  it('counts the collections of this thread from when it starts', async () => {
    port = mainCollections();
    expect(port.counts()).toEqual({ major: 0, minor: 0 });
    port.start();
    expect(churn()).toBe(4_000_000);
    // The entries are handed over a turn after the collections they describe.
    await vi.waitFor(() => expect(port!.counts().minor).toBeGreaterThan(0));
  });

  it('counts nothing more once stopped', async () => {
    port = mainCollections();
    port.start();
    churn();
    await vi.waitFor(() => expect(port!.counts().minor).toBeGreaterThan(0));
    port.stop();
    const stopped = port.counts();
    // Positive control: another count, still running, sees the collections that follow.
    const running = mainCollections();
    running.start();
    try {
      churn();
      await vi.waitFor(() => expect(running.counts().minor).toBeGreaterThan(0));
      expect(port.counts()).toEqual(stopped);
    } finally {
      running.stop();
    }
  });
});
