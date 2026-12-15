/**
 * The flight recorders of a running client: main's and each window's
 * (`FlightRecorder`), all under one folder and all put down at teardown.
 * Main's says its heap beside its stalls (`HeapWatch`); a window's thread has
 * no memory this process can read.
 */
import v8 from 'node:v8';

import { FlightRecorder } from './FlightRecorder';
import { HeapWatch } from './HeapWatch';
import { mainCollections } from './mainCollections';
import { mainHeapSampler } from './mainHeapSampler';
import { mainThreadProfiler } from './mainProfiler';
import type { ProfilerPort, StallMemoryPort } from '../../shared/profiler';

export class Recorders {
  private readonly running = new Set<FlightRecorder>();

  /** `directory` is where the kept profiles and `stalls.log` go, read per chunk. */
  constructor(private readonly directory: () => string) {}

  /** A thread sampled for stalls from now until it is disposed or the client quits. */
  record(thread: string, port: ProfilerPort, memory?: StallMemoryPort): { dispose(): void } {
    const recorder = new FlightRecorder({ thread, port, memory, directory: this.directory });
    this.running.add(recorder);
    recorder.start();
    return {
      dispose: () => {
        recorder.dispose();
        this.running.delete(recorder);
      }
    };
  }

  /** Main's own thread, through `node:inspector`, its heap said beside its stalls. */
  recordMain(): { dispose(): void } {
    const memory = new HeapWatch({
      sampler: mainHeapSampler(),
      collections: mainCollections(),
      memory: () => ({
        ...process.memoryUsage(),
        heapLimit: v8.getHeapStatistics().heap_size_limit
      })
    });
    return this.record('main', mainThreadProfiler(), memory);
  }

  /** Every recorder still running, each to be put down by the caller; none is running after. */
  takeAll(): Array<() => void> {
    const all = [...this.running].map((recorder) => () => recorder.dispose());
    this.running.clear();
    return all;
  }
}
