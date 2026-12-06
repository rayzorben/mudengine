import { console as inspectorConsole, Session } from 'node:inspector';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mainThreadProfiler } from '../mainProfiler';
import { setTuning } from '../tuning';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { CpuProfile } from '../../../shared/profiler';

/**
 * Work for the sampler: long enough for several samples at 1 ms. Read by its
 * length and never by its name, since V8 folds a function it has optimised
 * into its caller's frame.
 */
function spinForTheProfile(ms: number): number {
  const until = performance.now() + ms;
  let sum = 0;
  while (performance.now() < until) sum += Math.sqrt(sum + 1);
  return sum;
}

/** How long a chunk was sampled for, in milliseconds. */
const spanMs = (profile: CpuProfile): number => (profile.endTime - profile.startTime) / 1000;

/*
 * Only the hold's own clock is faked, so the work is sampled on the real one.
 * Each test ends with a chunk stopped, and running the hold out afterwards
 * stops the sampler and lets the inspector go before the next test begins.
 */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setTuning(DEFAULT_INTERNAL.tuning);
});

describe('mainThreadProfiler', () => {
  it('hands back each chunk with what ran in it, one after another', async () => {
    const port = mainThreadProfiler();
    await port.start(1000);
    spinForTheProfile(60);
    const first = await port.stop();
    await port.start(1000);
    spinForTheProfile(60);
    const second = await port.stop();

    for (const profile of [first, second]) {
      expect(profile.samples.length).toBeGreaterThan(5);
      expect(profile.timeDeltas.length).toBe(profile.samples.length);
      expect(spanMs(profile)).toBeGreaterThanOrEqual(55);
    }
    // The second chunk is its own stretch: it begins where it was started, after the first ended.
    expect(second.startTime).toBeGreaterThanOrEqual(first.endTime);
  });

  it('leaves what ran between two chunks out of both', async () => {
    const port = mainThreadProfiler();
    await port.start(1000);
    spinForTheProfile(30);
    const first = await port.stop();
    const began = performance.now();
    spinForTheProfile(200);
    const betweenMs = performance.now() - began;
    await port.start(1000);
    spinForTheProfile(30);
    const second = await port.stop();

    // The control: each chunk sampled the work that ran while it was open.
    expect(first.samples.length).toBeGreaterThan(5);
    expect(second.samples.length).toBeGreaterThan(5);
    // The work between them is in the gap, so neither chunk's span reaches it.
    expect((second.startTime - first.endTime) / 1000).toBeGreaterThanOrEqual(betweenMs - 1);
    expect(spanMs(first)).toBeLessThan(betweenMs);
    expect(spanMs(second)).toBeLessThan(betweenMs);
  });

  it('samples at the interval a chunk asks for, a changed one included', async () => {
    const port = mainThreadProfiler();
    await port.start(1000);
    spinForTheProfile(80);
    const fine = await port.stop();
    await port.start(10_000);
    spinForTheProfile(80);
    const coarse = await port.stop();

    expect(fine.samples.length).toBeGreaterThan(coarse.samples.length * 2);
    expect(coarse.samples.length).toBeGreaterThan(0);
  });

  it('refuses a stop with no chunk open', async () => {
    const port = mainThreadProfiler();
    await expect(port.stop()).rejects.toThrow('never started');
    await port.start(1000);
    await port.stop();
    await expect(port.stop()).rejects.toThrow('never started');
  });

  it('stops sampling on its own when no chunk follows within a chunk’s time', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      diagnostics: { ...DEFAULT_INTERNAL.tuning.diagnostics, chunkMs: 20 }
    });
    const ended = vi.spyOn(inspectorConsole, 'profileEnd');
    const disconnected = vi.spyOn(Session.prototype, 'disconnect');
    const port = mainThreadProfiler();
    await port.start(1000);
    await port.stop();
    // The chunk itself ended; what holds the sampler has not, until a chunk's time has passed.
    expect(ended.mock.calls.map(([title]) => title)).toEqual(['chunk-1']);
    vi.advanceTimersByTime(19);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(disconnected).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ended.mock.calls.map(([title]) => title)).toEqual(['chunk-1', 'between-1']);
    expect(disconnected).toHaveBeenCalledTimes(1);

    // And a chunk asked for after that is sampled like the first.
    await port.start(1000);
    spinForTheProfile(60);
    expect((await port.stop()).samples.length).toBeGreaterThan(5);
  });

  it('says so when the inspector refuses, and starts on the next ask', async () => {
    const refused = vi
      .spyOn(Session.prototype, 'post')
      .mockImplementationOnce(((_method: string, _params: unknown, done: (error: Error) => void) =>
        done(new Error('the inspector is taken'))) as never);
    const port = mainThreadProfiler();
    await expect(port.start(1000)).rejects.toThrow('the inspector is taken');
    expect(refused).toHaveBeenCalledWith('Profiler.enable', undefined, expect.any(Function));
    await expect(port.stop()).rejects.toThrow('never started');

    await port.start(1000);
    spinForTheProfile(60);
    expect((await port.stop()).samples.length).toBeGreaterThan(5);
  });

  it('ends what held the sampler once, when the next chunk has begun', async () => {
    const began = vi.spyOn(inspectorConsole, 'profile');
    const ended = vi.spyOn(inspectorConsole, 'profileEnd');
    const port = mainThreadProfiler();
    await port.start(1000);
    await port.stop();
    await port.start(1000);
    expect(began.mock.calls.map(([title]) => title)).toEqual(['chunk-1', 'between-1', 'chunk-2']);
    expect(ended.mock.calls.map(([title]) => title)).toEqual(['chunk-1', 'between-1']);
    // Its own clock went with it: a chunk's time later nothing more is ended.
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.diagnostics.chunkMs);
    expect(ended).toHaveBeenCalledTimes(2);
    await port.stop();
  });
});
