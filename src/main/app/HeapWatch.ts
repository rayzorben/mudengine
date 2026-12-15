/**
 * Main's heap beside its stalls (2026-12-14): on the hosted client the
 * collector's pause grew from 0.3 s to 1.2 s over a day of running, and
 * nothing said how large the heap was or what was alive in it. The size, and
 * how many collections ran since the last line, are the words of a line the
 * flight recorder writes each chunk. Allocations are
 * sampled from the start (`heapSampleBytes`, read then), and where the
 * collector ran for `heapProfileGcShare` of a kept chunk's stall, what is alive
 * is written beside the chunk by where it was allocated, at most once each
 * `heapProfileEveryMs`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { keepNewest } from './keepNewest';
import { tuning } from './tuning';
import type {
  CollectionCounts,
  CollectionsPort,
  HeapSamplerPort,
  StallMemoryPort
} from '../../shared/profiler';
import { errorMessage } from '../../shared/values';

/** A heap profile's file name ends in this, after the chunk's own stem. */
const HEAP_PROFILE = '.heapprofile';

export interface HeapWatchParts {
  sampler: HeapSamplerPort;
  collections: CollectionsPort;
  /** The process's memory now, in bytes (`process.memoryUsage`), and the most V8 lets the heap reach. */
  memory(): {
    heapUsed: number;
    heapTotal: number;
    heapLimit: number;
    external: number;
    rss: number;
  };
  now?: () => number;
}

/** Bytes as whole megabytes. */
function megabytes(bytes: number): number {
  return Math.round(bytes / 1_048_576);
}

export class HeapWatch implements StallMemoryPort {
  private sampling = false;
  /** When the last heap profile was written; null before the first. */
  private wroteAt: number | null = null;
  private readonly now: () => number;
  /** The collections counted when the last line was said. */
  private said: CollectionCounts = { major: 0, minor: 0 };

  constructor(private readonly parts: HeapWatchParts) {
    this.now = parts.now ?? (() => Date.now());
  }

  async start(): Promise<string | null> {
    // Counted whether or not allocations are sampled: it costs a callback per collection.
    this.parts.collections.start();
    const every = tuning().diagnostics.heapSampleBytes;
    if (every <= 0) return null;
    try {
      await this.parts.sampler.start(every);
    } catch (error) {
      return `the heap is not sampled: ${errorMessage(error)}`;
    }
    this.sampling = true;
    return null;
  }

  figures(): string {
    const { heapUsed, heapTotal, heapLimit, external, rss } = this.parts.memory();
    const counted = this.parts.collections.counts();
    const major = counted.major - this.said.major;
    const minor = counted.minor - this.said.minor;
    this.said = counted;
    return `heap ${megabytes(heapUsed)} MB of ${megabytes(heapTotal)} MB (limit ${megabytes(heapLimit)} MB), ${megabytes(external)} MB outside it, ${megabytes(rss)} MB resident; ${major} major and ${minor} minor collections since the last line`;
  }

  async kept(collectorShare: number, directory: string, stem: string): Promise<string | null> {
    const { heapProfileGcShare, heapProfileEveryMs, kept } = tuning().diagnostics;
    if (!this.sampling || collectorShare < heapProfileGcShare) return null;
    const now = this.now();
    const last = this.wroteAt;
    if (last !== null && now - last < heapProfileEveryMs) return null;
    // Claimed before the write, so two chunks kept close together write one file.
    this.wroteAt = now;
    const name = `${stem}${HEAP_PROFILE}`;
    try {
      const profile = await this.parts.sampler.take();
      await fs.mkdir(directory, { recursive: true });
      // The older ones go first, so a failure here is one with nothing written.
      await keepNewest(directory, HEAP_PROFILE, Math.max(0, kept - 1));
      await fs.writeFile(path.join(directory, name), JSON.stringify(profile));
    } catch (error) {
      // Nothing was written: the next kept chunk tries again.
      this.wroteAt = last;
      throw error;
    }
    return name;
  }

  dispose(): void {
    this.sampling = false;
    this.parts.collections.stop();
    this.parts.sampler.stop();
  }
}
