/**
 * Main's own thread as the flight recorder samples it, through
 * `node:inspector` in this process.
 *
 * V8 walks the whole heap for compiled code each time its sampler starts with
 * none running: 440 to 730 ms on the hosted client with seven characters
 * (2026-12-06), once a chunk, with every character and window waiting. So the
 * sampler is kept running from one chunk to the next. A chunk is a console
 * profile, and `stop` begins another that only holds the sampler until the
 * next `start` ends it. Measured with 380 MB on the heap: 150 to 180 ms a
 * chunk before, under 1 ms after.
 */
import { Session, console as inspectorConsole } from 'node:inspector';

import { tuning } from './tuning';
import type { CpuProfile, ProfilerPort } from '../../shared/profiler';

/** One inspector command, awaited: its failure is the caller's. */
function post(session: Session, method: string, params?: object): Promise<void> {
  return new Promise((resolve, reject) => {
    session.post(method, params, (error) => (error ? reject(error) : resolve()));
  });
}

/** The profile a finished console profile carries, or null where the announcement is not one. */
function profileOf(params: unknown): CpuProfile | null {
  const profile = (params as { profile?: Partial<CpuProfile> } | null)?.profile;
  if (profile === undefined || profile === null) return null;
  const whole =
    Array.isArray(profile.nodes) &&
    Array.isArray(profile.samples) &&
    Array.isArray(profile.timeDeltas) &&
    typeof profile.startTime === 'number' &&
    typeof profile.endTime === 'number';
  return whole ? (profile as CpuProfile) : null;
}

export function mainThreadProfiler(): ProfilerPort {
  let session: Session | null = null;
  let intervalUs: number | null = null;
  let serial = 0;
  /** The chunk being sampled, by its profile's title. */
  let chunk: string | null = null;
  /** The profile holding the sampler between a `stop` and the next `start`. */
  let held: { title: string; timer: NodeJS.Timeout } | null = null;
  /** The chunk `stop` is ending, and its profile: the inspector announces it before `profileEnd` returns. */
  let ending: { title: string; profile: CpuProfile | null } | null = null;
  /** Read through a call, since the listener writes it from inside `profileEnd`. */
  const announced = (): CpuProfile | null => ending?.profile ?? null;

  const release = (): void => {
    if (held === null) return;
    clearTimeout(held.timer);
    inspectorConsole.profileEnd(held.title);
    held = null;
  };

  /** No chunk followed the last: the sampler stops and the inspector is let go. */
  const letGo = (): void => {
    release();
    session?.disconnect();
    session = null;
    intervalUs = null;
  };

  const connected = async (): Promise<Session> => {
    if (session !== null) return session;
    const opened = new Session();
    opened.connect();
    opened.on('Profiler.consoleProfileFinished', (message) => {
      // Only the chunk being ended is kept; what held the sampler is dropped as it ends.
      const params: { title?: string } = message.params;
      if (ending !== null && params.title === ending.title) ending.profile = profileOf(params);
    });
    try {
      await post(opened, 'Profiler.enable');
    } catch (error) {
      opened.disconnect();
      throw error;
    }
    session = opened;
    return opened;
  };

  return {
    start: async (wantedUs) => {
      const inspector = await connected();
      if (wantedUs !== intervalUs) {
        // The interval is the sampler's, and it changes only while nothing runs.
        release();
        await post(inspector, 'Profiler.setSamplingInterval', { interval: wantedUs });
        intervalUs = wantedUs;
      }
      const unread = chunk;
      serial += 1;
      chunk = `chunk-${serial}`;
      inspectorConsole.profile(chunk);
      release();
      // A start over a chunk never stopped begins again: what the old chunk sampled is dropped.
      if (unread !== null) inspectorConsole.profileEnd(unread);
    },
    stop: async () => {
      if (chunk === null) throw new Error('the profiler was never started');
      const title = chunk;
      chunk = null;
      /*
       * Held until the next chunk starts. A recorder that starts none (its
       * chunk length set to 0, or put down) leaves it, so after one chunk's
       * time it ends on its own and the sampler stops.
       */
      const holding = `between-${serial}`;
      inspectorConsole.profile(holding);
      const timer = setTimeout(letGo, Math.max(1, tuning().diagnostics.chunkMs));
      timer.unref();
      held = { title: holding, timer };
      ending = { title, profile: null };
      inspectorConsole.profileEnd(title);
      const profile = announced();
      ending = null;
      if (profile === null) throw new Error(`the inspector handed back no profile for ${title}`);
      return profile;
    }
  };
}
