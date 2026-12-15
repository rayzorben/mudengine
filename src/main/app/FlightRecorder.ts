/**
 * A flight recorder for lag (2026-10-01, the user's ask: the client stalls at
 * startup and on some clicks, and a profile attached afterwards misses it).
 * A thread is sampled in chunks of `tuning.diagnostics.chunkMs`. At the end of
 * each chunk its profile is read for busy stretches (`stallsIn`); one at least
 * `stallMs` long keeps the chunk as a `.cpuprofile` beside a line in
 * `stalls.log` naming what ran (`stalls.log.1` past `logBytes`). A quick chunk
 * is dropped. A stall across the end of a chunk is judged as two halves. The
 * thread is whatever `ProfilerPort` reaches; a port that cannot start is said
 * once and left alone. With a `memory`, each chunk says the heap's size and a
 * kept chunk may keep what is alive beside it (`HeapWatch`).
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { appendRotating } from './appendRotating';
import { keepNewest } from './keepNewest';
import { tuning } from './tuning';
import { collectorShare, stallsIn } from './stallProfile';
import type { CpuProfile, ProfilerPort, StallMemoryPort } from '../../shared/profiler';
import { errorMessage, timeOfDay } from '../../shared/values';

/** A kept chunk's file name ends in this, after its stem. */
const CPU_PROFILE = '.cpuprofile';

export interface FlightRecorderOptions {
  /** `main`, or a window's name: in each file's name and each log line. */
  thread: string;
  port: ProfilerPort;
  /** The thread's memory, where it can be read: main's. */
  memory?: StallMemoryPort;
  /** Where the kept profiles and `stalls.log` go. Read per chunk. */
  directory(): string;
  now?: () => number;
}

export class FlightRecorder {
  private timer: NodeJS.Timeout | null = null;
  private chunkStart = 0;
  private stopped = false;
  /** Whether `memory` has been asked to start: once, with the first chunk. */
  private memoryAsked = false;
  private readonly now: () => number;

  constructor(private readonly options: FlightRecorderOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  /** Starts the first chunk; with `chunkMs` 0, nothing is sampled. */
  start(): void {
    if (tuning().diagnostics.chunkMs <= 0) return;
    void this.begin();
  }

  /** Samples nothing more and reads nothing: the thread is going away. */
  dispose(): void {
    this.stopped = true;
    this.chunkStart = 0;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.options.memory?.dispose();
  }

  private async begin(): Promise<void> {
    if (this.stopped) return;
    await this.startMemory();
    if (this.stopped) return;
    try {
      await this.options.port.start(tuning().diagnostics.sampleUs);
    } catch (error) {
      await this.note(`not recording ${this.options.thread}: ${errorMessage(error)}`);
      this.stopped = true;
      return;
    }
    // Disposed while the profiler was starting: nothing is owed a timer.
    if (this.stopped) return;
    this.chunkStart = this.now();
    this.timer = setTimeout(() => void this.next(), tuning().diagnostics.chunkMs);
    // A recorder never keeps the process alive on its own.
    this.timer.unref();
  }

  /** Asks `memory` to start, once; what it cannot do is said and the stalls are recorded without it. */
  private async startMemory(): Promise<void> {
    const memory = this.options.memory;
    if (memory === undefined || this.memoryAsked) return;
    this.memoryAsked = true;
    const refused = await memory.start();
    if (refused !== null) await this.note(`${this.options.thread}: ${refused}`);
  }

  private async next(): Promise<void> {
    this.timer = null;
    await this.end();
    if (tuning().diagnostics.chunkMs > 0) await this.begin();
  }

  /** Stops the profiler and keeps the chunk if anything in it stalled. */
  private async end(): Promise<void> {
    if (this.chunkStart === 0) return;
    const started = this.chunkStart;
    this.chunkStart = 0;
    let profile: CpuProfile;
    try {
      profile = await this.options.port.stop();
    } catch (error) {
      if (!this.stopped) {
        await this.note(
          `${this.options.thread}: the profile could not be read: ${errorMessage(error)}`
        );
      }
      return;
    }
    const { thread, memory } = this.options;
    // Every chunk, kept or not: the heap's size over a day is read off these lines.
    if (memory !== undefined) await this.note(`${thread} ${memory.figures()}`);
    const { stallMs, kept } = tuning().diagnostics;
    const stalls = stallsIn(profile, stallMs);
    if (stalls.length === 0) return;
    const directory = this.options.directory();
    const stem = `${new Date(started).toISOString().replace(/[:.]/g, '-')}-${thread}`;
    const name = `${stem}${CPU_PROFILE}`;
    try {
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, name), JSON.stringify(profile));
      // Only the newest `kept` profiles stay.
      await keepNewest(directory, CPU_PROFILE, kept);
    } catch (error) {
      await this.note(`${thread}: the profile could not be written: ${errorMessage(error)}`);
    }
    for (const stall of stalls) {
      const frames = stall.top
        .map((each) => `${Math.round(each.share * 100)}% ${each.frame}`)
        .join(' | ');
      await this.note(
        `${thread} busy ${Math.round(stall.durationMs)}ms at ${timeOfDay(started + stall.atMs)} (${name}): ${frames}`
      );
    }
    if (memory === undefined) return;
    try {
      const alive = await memory.kept(Math.max(...stalls.map(collectorShare)), directory, stem);
      if (alive !== null) await this.note(`${thread} heap by where it was allocated: ${alive}`);
    } catch (error) {
      await this.note(`${thread}: the heap could not be written: ${errorMessage(error)}`);
    }
  }

  private async note(line: string): Promise<void> {
    try {
      await appendRotating(
        path.join(this.options.directory(), 'stalls.log'),
        `${timeOfDay(this.now())} ${line}\n`,
        tuning().diagnostics.logBytes
      );
    } catch (error) {
      console.error(
        `flight recorder: ${line} (the log could not be written: ${errorMessage(error)})`
      );
    }
  }
}
