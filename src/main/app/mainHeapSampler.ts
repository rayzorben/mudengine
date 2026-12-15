/**
 * Main's own allocations as `HeapWatch` samples them, through
 * `node:inspector` in this process: V8's sampling heap profiler, which keeps
 * a sample only while what it sampled is alive. On an inspector session of
 * its own, so the CPU sampler's (`mainProfiler.ts`) comes and goes without it.
 */
import { Session } from 'node:inspector';

import { ask } from './inspectorAsk';
import type { HeapProfile, HeapSamplerPort } from '../../shared/profiler';

export function mainHeapSampler(): HeapSamplerPort {
  let session: Session | null = null;

  const stop = (): void => {
    session?.disconnect();
    session = null;
  };

  return {
    start: async (intervalBytes) => {
      stop();
      const opened = new Session();
      opened.connect();
      try {
        await ask(opened, 'HeapProfiler.startSampling', { samplingInterval: intervalBytes });
      } catch (error) {
        opened.disconnect();
        throw error;
      }
      session = opened;
    },
    take: async () => {
      if (session === null) throw new Error('the heap is not being sampled');
      const { profile } = await ask<{ profile: HeapProfile }>(
        session,
        'HeapProfiler.getSamplingProfile'
      );
      return profile;
    },
    stop
  };
}
