/**
 * Sampling a thread's CPU: the profile V8 writes and the port that starts and
 * stops it. Declared here, below both the flight recorder that reads a
 * profile (`src/main/app/FlightRecorder.ts`) and the hosts that reach a
 * thread (main through `node:inspector`, a window through its debugger).
 */

/** The parts of a `.cpuprofile` the client reads. */
export interface CpuProfile {
  nodes: Array<{
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number };
    children?: number[];
  }>;
  startTime: number;
  endTime: number;
  samples: number[];
  timeDeltas: number[];
}

/** Starting and stopping a sampling profiler on one thread. */
export interface ProfilerPort {
  start(intervalUs: number): Promise<void>;
  stop(): Promise<CpuProfile>;
}

/**
 * What V8's sampling heap profiler hands back: what is alive of what was
 * sampled, by where it was allocated. Written whole as a `.heapprofile`,
 * which DevTools › Memory opens.
 */
export interface HeapProfile {
  head: unknown;
  samples?: unknown;
}

/** Sampling one thread's allocations from `start` on, and reading what of them is still alive. */
export interface HeapSamplerPort {
  /** One allocation sampled about every `intervalBytes` allocated. */
  start(intervalBytes: number): Promise<void>;
  take(): Promise<HeapProfile>;
  /** Samples nothing more; safe where it never started. */
  stop(): void;
}

/** How many collections a thread has run since it began counting, by kind. */
export interface CollectionCounts {
  /** Of the whole heap: everything alive is marked again. */
  major: number;
  /** Of the young generation alone. */
  minor: number;
}

/** Counting one thread's collections from `start` on. */
export interface CollectionsPort {
  start(): void;
  counts(): CollectionCounts;
  /** Counts nothing more; safe where it never started. */
  stop(): void;
}

/**
 * A thread's memory as the recorder of its stalls says it: main's is
 * `HeapWatch`, and a window's thread has none.
 */
export interface StallMemoryPort {
  /** Begins watching; why it cannot say what is alive, or null. */
  start(): Promise<string | null>;
  /** The heap's size now, as the words of a log line. */
  figures(): string;
  /**
   * A chunk was kept under `stem` in `directory`, the collector on the stack
   * for `collectorShare` of its worst stall: the name of the file written for
   * what is alive, or null where none was.
   */
  kept(collectorShare: number, directory: string, stem: string): Promise<string | null>;
  dispose(): void;
}
