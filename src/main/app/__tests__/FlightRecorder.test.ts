import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FlightRecorder } from '../FlightRecorder';
import { setTuning } from '../tuning';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { CpuProfile, ProfilerPort, StallMemoryPort } from '../../../shared/profiler';

let directory: string | null = null;
let recorder: FlightRecorder | null = null;

afterEach(() => {
  recorder?.dispose();
  recorder = null;
  if (directory !== null) fs.rmSync(directory, { recursive: true, force: true });
  directory = null;
  setTuning(DEFAULT_INTERNAL.tuning);
});

/**
 * A chunk of samples, each a frame and how long it lasted: `(idle)` breaks a
 * stretch, and the collector's frame is V8's own. A sample lasts until the
 * next (`stallsIn`), so each delta is the sample before's, and one idle
 * sample closes the last.
 */
function chunk(samples: Array<['(idle)' | '(garbage collector)' | 'work', number]>): CpuProfile {
  const ids = { '(idle)': 2, '(garbage collector)': 3, work: 4 } as const;
  const frame = (functionName: string, url = '') => ({ functionName, url, lineNumber: 0 });
  return {
    nodes: [
      { id: 1, callFrame: frame('(root)'), children: [2, 3, 4] },
      { id: 2, callFrame: frame('(idle)') },
      { id: 3, callFrame: frame('(garbage collector)') },
      { id: 4, callFrame: frame('work', 'file:///x/src/Router.ts') }
    ],
    startTime: 0,
    endTime: samples.reduce((sum, [, ms]) => sum + ms * 1000, 0),
    samples: [...samples.map(([name]) => ids[name]), ids['(idle)']],
    timeDeltas: [0, ...samples.map(([, ms]) => ms * 1000)]
  };
}

/** A profiler that hands back these chunks in turn, then quiet ones. */
function profiler(chunks: CpuProfile[]): ProfilerPort {
  const quiet = chunk([['(idle)', 10]]);
  return { start: async () => undefined, stop: async () => chunks.shift() ?? quiet };
}

/** Records each chunk in a few milliseconds, into a folder of its own. */
function recording(port: ProfilerPort, memory?: StallMemoryPort) {
  setTuning({
    ...DEFAULT_INTERNAL.tuning,
    diagnostics: { ...DEFAULT_INTERNAL.tuning.diagnostics, chunkMs: 5 }
  });
  const into = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-'));
  directory = into;
  recorder = new FlightRecorder({ thread: 'main', port, memory, directory: () => into });
  recorder.start();
  const log = (): string[] => {
    const file = path.join(into, 'stalls.log');
    if (!fs.existsSync(file)) return [];
    // Each line opens with its time of day, which a test does not read.
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => line.slice(line.indexOf(' ') + 1));
  };
  return { into, log };
}

/** 300 ms without a break, the collector in four of its five samples: a share is of samples. */
const HELD = chunk([
  ['(idle)', 5],
  ['(garbage collector)', 60],
  ['(garbage collector)', 60],
  ['(garbage collector)', 60],
  ['(garbage collector)', 60],
  ['work', 60],
  ['(idle)', 5]
]);

describe('the flight recorder', () => {
  it('keeps a chunk that stalled and names what ran in it', async () => {
    const { into, log } = recording(profiler([HELD]));
    await vi.waitFor(() => expect(log().some((line) => line.startsWith('main busy'))).toBe(true));
    const [stall] = log();
    expect(stall).toMatch(
      /^main busy 300ms at \S+ \(\S+-main\.cpuprofile\): 80% \(garbage collector\) \| 20% work/
    );
    expect(fs.readdirSync(into).filter((file) => file.endsWith('.cpuprofile'))).toHaveLength(1);
  });

  it('says the heap each chunk, stalled or not, where the thread’s memory is read', async () => {
    const memory: StallMemoryPort = {
      start: async () => null,
      figures: () => 'heap 812 MB of 1004 MB',
      kept: vi.fn<StallMemoryPort['kept']>(async () => null),
      dispose: vi.fn()
    };
    const { log } = recording(profiler([]), memory);
    await vi.waitFor(() => expect(log().length).toBeGreaterThanOrEqual(2));
    expect(new Set(log())).toEqual(new Set(['main heap 812 MB of 1004 MB']));
    // Nothing stalled, so nothing was kept to write a heap beside.
    expect(memory.kept).not.toHaveBeenCalled();
  });

  it('hands a kept chunk’s collector share to the memory, and names the file it wrote', async () => {
    const memory: StallMemoryPort = {
      start: async () => null,
      figures: () => 'heap 812 MB of 1004 MB',
      kept: vi.fn<StallMemoryPort['kept']>(async (_share, _into, stem) => `${stem}.heapprofile`),
      dispose: vi.fn()
    };
    const { into, log } = recording(profiler([HELD]), memory);
    await vi.waitFor(() => expect(log().some((line) => line.includes('heap by'))).toBe(true));
    expect(memory.kept).toHaveBeenCalledWith(0.8, into, expect.stringMatching(/-main$/));
    const lines = log();
    const stalled = lines.findIndex((line) => line.startsWith('main busy'));
    // The heap's size, the stall, then the file, in that order.
    expect(lines[stalled - 1]).toBe('main heap 812 MB of 1004 MB');
    expect(lines[stalled + 1]).toMatch(
      /^main heap by where it was allocated: \S+-main\.heapprofile$/
    );
  });

  it('says what the memory cannot do, once, and records the stalls without it', async () => {
    const memory: StallMemoryPort = {
      start: vi.fn<StallMemoryPort['start']>(async () => 'the heap is not sampled: no inspector'),
      figures: () => 'heap 812 MB of 1004 MB',
      kept: async () => null,
      dispose: vi.fn()
    };
    const { log } = recording(profiler([HELD]), memory);
    await vi.waitFor(() => expect(log().some((line) => line.startsWith('main busy'))).toBe(true));
    await vi.waitFor(() => expect(log().length).toBeGreaterThanOrEqual(5));
    expect(log().filter((line) => line.includes('not sampled'))).toEqual([
      'main: the heap is not sampled: no inspector'
    ]);
    expect(memory.start).toHaveBeenCalledTimes(1);
  });

  it('puts the memory down with itself', () => {
    const memory: StallMemoryPort = {
      start: async () => null,
      figures: () => '',
      kept: async () => null,
      dispose: vi.fn()
    };
    recording(profiler([]), memory);
    recorder?.dispose();
    expect(memory.dispose).toHaveBeenCalledTimes(1);
  });
});
