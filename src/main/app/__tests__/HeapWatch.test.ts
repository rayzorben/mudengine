import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HeapWatch } from '../HeapWatch';
import { setTuning } from '../tuning';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type {
  CollectionCounts,
  CollectionsPort,
  HeapProfile,
  HeapSamplerPort
} from '../../../shared/profiler';

const MB = 1_048_576;
const PROFILE: HeapProfile = { head: { selfSize: 0, children: [] } };

let directory: string | null = null;

afterEach(() => {
  if (directory !== null) fs.rmSync(directory, { recursive: true, force: true });
  directory = null;
  setTuning(DEFAULT_INTERNAL.tuning);
});

/** A sampler that hands back one profile, as V8's does once it is sampling. */
function sampler(over: Partial<HeapSamplerPort> = {}): HeapSamplerPort & { started: number[] } {
  const started: number[] = [];
  return {
    started,
    start: async (intervalBytes) => void started.push(intervalBytes),
    take: async () => PROFILE,
    stop: vi.fn(),
    ...over
  };
}

/** Collections counted as the test says them, and whether the count was started and stopped. */
function collections(): CollectionsPort & { seen: CollectionCounts; running: boolean } {
  const port = {
    seen: { major: 0, minor: 0 },
    running: false,
    start: () => void (port.running = true),
    counts: () => ({ ...port.seen }),
    stop: () => void (port.running = false)
  };
  return port;
}

function watch(port: HeapSamplerPort, clock = { now: 1_000_000 }, counted = collections()) {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'heap-watch-'));
  const heap = new HeapWatch({
    sampler: port,
    collections: counted,
    memory: () => ({
      heapUsed: 812 * MB,
      heapTotal: 1004 * MB,
      heapLimit: 2096 * MB,
      external: 43 * MB,
      rss: 1880 * MB
    }),
    now: () => clock.now
  });
  return { heap, clock, directory, counted };
}

describe('main’s heap beside its stalls', () => {
  it('says the heap’s size in megabytes, and the collections since it last said', async () => {
    const { heap, counted } = watch(sampler());
    await heap.start();
    expect(counted.running).toBe(true);
    counted.seen = { major: 2, minor: 41 };
    expect(heap.figures()).toBe(
      'heap 812 MB of 1004 MB (limit 2096 MB), 43 MB outside it, 1880 MB resident; 2 major and 41 minor collections since the last line'
    );
    counted.seen = { major: 3, minor: 50 };
    expect(heap.figures()).toContain('; 1 major and 9 minor collections since the last line');
    heap.dispose();
    expect(counted.running).toBe(false);
  });

  it('samples allocations at the tuned interval, and none at 0', async () => {
    const port = sampler();
    const { heap } = watch(port);
    expect(await heap.start()).toBeNull();
    expect(port.started).toEqual([DEFAULT_INTERNAL.tuning.diagnostics.heapSampleBytes]);

    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      diagnostics: { ...DEFAULT_INTERNAL.tuning.diagnostics, heapSampleBytes: 0 }
    });
    const off = sampler();
    const unsampled = watch(off);
    expect(await unsampled.heap.start()).toBeNull();
    expect(off.started).toEqual([]);
    // Nothing sampled, so nothing to write however long the collector ran.
    expect(await unsampled.heap.kept(1, unsampled.directory, 'chunk-main')).toBeNull();
  });

  it('says why where the sampler cannot start, and writes nothing after', async () => {
    const port = sampler({ start: () => Promise.reject(new Error('no inspector')) });
    const { heap, directory: into } = watch(port);
    expect(await heap.start()).toBe('the heap is not sampled: no inspector');
    expect(await heap.kept(1, into, 'chunk-main')).toBeNull();
    expect(fs.readdirSync(into)).toEqual([]);
  });

  it('writes what is alive beside a chunk the collector held, and not beside another', async () => {
    const { heap, directory: into } = watch(sampler());
    await heap.start();
    const share = DEFAULT_INTERNAL.tuning.diagnostics.heapProfileGcShare;
    expect(await heap.kept(share - 0.01, into, 'early-main')).toBeNull();
    // Positive control: at the share, the file is written.
    expect(await heap.kept(share, into, 'late-main')).toBe('late-main.heapprofile');
    expect(fs.readdirSync(into)).toEqual(['late-main.heapprofile']);
    expect(JSON.parse(fs.readFileSync(path.join(into, 'late-main.heapprofile'), 'utf8'))).toEqual(
      PROFILE
    );
  });

  it('writes one no sooner than the last by the tuned time', async () => {
    const { heap, clock, directory: into } = watch(sampler());
    await heap.start();
    const every = DEFAULT_INTERNAL.tuning.diagnostics.heapProfileEveryMs;
    expect(await heap.kept(1, into, 'a-main')).toBe('a-main.heapprofile');
    clock.now += every - 1;
    expect(await heap.kept(1, into, 'b-main')).toBeNull();
    clock.now += 1;
    expect(await heap.kept(1, into, 'c-main')).toBe('c-main.heapprofile');
    expect(fs.readdirSync(into).sort()).toEqual(['a-main.heapprofile', 'c-main.heapprofile']);
  });

  it('tries again at the next chunk where the profile could not be taken', async () => {
    let fails = true;
    const port = sampler({
      take: () => (fails ? Promise.reject(new Error('not now')) : Promise.resolve(PROFILE))
    });
    const { heap, directory: into } = watch(port);
    await heap.start();
    await expect(heap.kept(1, into, 'a-main')).rejects.toThrow('not now');
    fails = false;
    expect(await heap.kept(1, into, 'b-main')).toBe('b-main.heapprofile');
  });

  it('keeps only the newest files', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      diagnostics: { ...DEFAULT_INTERNAL.tuning.diagnostics, kept: 2, heapProfileEveryMs: 1 }
    });
    const { heap, clock, directory: into } = watch(sampler());
    await heap.start();
    for (const stem of ['a-main', 'b-main', 'c-main']) {
      clock.now += 10;
      await heap.kept(1, into, stem);
    }
    expect(fs.readdirSync(into).sort()).toEqual(['b-main.heapprofile', 'c-main.heapprofile']);
  });

  it('stops the sampler when put down', async () => {
    const port = sampler();
    const { heap, directory: into } = watch(port);
    await heap.start();
    heap.dispose();
    expect(port.stop).toHaveBeenCalledTimes(1);
    expect(await heap.kept(1, into, 'a-main')).toBeNull();
  });
});
