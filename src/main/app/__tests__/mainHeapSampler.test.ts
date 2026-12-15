import { afterEach, describe, expect, it } from 'vitest';

import { mainHeapSampler } from '../mainHeapSampler';
import type { HeapSamplerPort } from '../../../shared/profiler';

let port: HeapSamplerPort | null = null;

afterEach(() => {
  port?.stop();
  port = null;
});

/** The bytes a sampled profile says are alive, summed over its tree. */
function alive(node: unknown): number {
  const { selfSize = 0, children = [] } = node as { selfSize?: number; children?: unknown[] };
  return selfSize + children.reduce<number>((sum, child) => sum + alive(child), 0);
}

describe('mainHeapSampler', () => {
  it('hands back what is alive of what was allocated since it started', async () => {
    port = mainHeapSampler();
    await port.start(1024);
    // Held until the profile is read: a megabyte or so of small arrays.
    const held = Array.from({ length: 20_000 }, (_, index) => [index, index + 1, index + 2]);
    const profile = await port.take();
    expect(held).toHaveLength(20_000);
    expect(alive(profile.head)).toBeGreaterThan(100_000);
  });

  it('refuses to read a heap it is not sampling', async () => {
    port = mainHeapSampler();
    await expect(port.take()).rejects.toThrow('the heap is not being sampled');
    await port.start(1024);
    port.stop();
    await expect(port.take()).rejects.toThrow('the heap is not being sampled');
  });
});
