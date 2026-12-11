/**
 * The hunting planner's jobs run on worker threads (`huntWorker.ts`), so
 * pricing every lair for a party (0.4 to 1.4 s on Paradigm, 2026-11-28) and
 * a gear search are off the thread that holds the sockets. One pool for the
 * app, `hunting.planThreads` workers, each given one job at a time, the rest
 * queued in the order asked. A job dropped while a worker runs it stops that
 * worker, so a search nobody waits for does not hold the next one up.
 *
 * A worker that fails, or a job that cannot be posted to one, is said once,
 * and every job from then on goes to the runner the composition root hands in
 * (`HuntSlices`, on main), the ones queued or running included.
 */
import { Worker } from 'node:worker_threads';

import { errorMessage } from '../../shared/values';
import type { HuntAnswer, HuntJob, HuntRunner } from './huntBench';
import type { HuntWork, HuntWorkDone } from './huntWorker';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';

interface Run {
  readonly id: number;
  readonly job: HuntJob;
  readonly done: (answer: HuntAnswer | null) => void;
  dropped: boolean;
  /** Drops it where it went after a failure. */
  dropMoved: (() => void) | null;
}

interface Thread {
  readonly worker: Worker;
  running: Run | null;
}

type Fallback = HuntRunner & { dispose(): void };

export class HuntPool implements HuntRunner {
  private readonly threads: Thread[] = [];
  private readonly waiting: Run[] = [];
  private nextId = 1;
  /** Set once a worker fails: where every job goes from then on. */
  private fallback: Fallback | null = null;
  private disposed = false;

  constructor(
    /** The worker's built entry (`huntWorker.js` beside `index.js`). */
    private readonly workerFile: string,
    private readonly say: (message: string) => void,
    /** Where jobs go once a worker has failed. */
    private readonly fallbackOf: () => Fallback
  ) {}

  run(job: HuntJob, done: (answer: HuntAnswer | null) => void): () => void {
    if (this.disposed) return () => undefined;
    if (this.fallback !== null) return this.fallback.run(job, done);
    const run: Run = { id: this.nextId++, job, done, dropped: false, dropMoved: null };
    this.waiting.push(run);
    this.pump();
    return () => this.drop(run);
  }

  /** Stops every worker; nothing runs or starts after. */
  dispose(): void {
    this.disposed = true;
    for (const thread of this.threads) void thread.worker.terminate();
    this.threads.length = 0;
    this.waiting.length = 0;
    this.fallback?.dispose();
  }

  private drop(run: Run): void {
    if (run.dropped) return;
    run.dropped = true;
    run.dropMoved?.();
    const at = this.threads.findIndex((thread) => thread.running === run);
    if (at === -1) return;
    // Out of the list first, so its exit is not read as a failure.
    const [thread] = this.threads.splice(at, 1);
    void thread?.worker.terminate();
    this.pump();
  }

  /** Hands the next jobs to idle workers, starting one while under the count. */
  private pump(): void {
    while (this.waiting.length > 0 && this.fallback === null) {
      const run = this.waiting[0]!;
      if (run.dropped) {
        this.waiting.shift();
        continue;
      }
      const thread = this.idle();
      if (thread === null) return;
      this.waiting.shift();
      thread.running = run;
      const work: HuntWork = { id: run.id, job: run.job };
      try {
        thread.worker.postMessage(work);
      } catch (error) {
        // A job that cannot be cloned to the worker: the slices take it, and every job after.
        this.fail(errorMessage(error));
        return;
      }
    }
  }

  private idle(): Thread | null {
    if (this.disposed) return null;
    const free = this.threads.find((thread) => thread.running === null);
    if (free !== undefined) return free;
    if (this.threads.length >= Math.max(1, tuning().hunting.planThreads)) return null;
    return this.start();
  }

  private start(): Thread {
    const worker = new Worker(this.workerFile);
    const thread: Thread = { worker, running: null };
    worker.on('message', (message: HuntWorkDone) => {
      // An answer after the pool failed or was put down: its job went elsewhere, or nowhere.
      if (!this.threads.includes(thread)) return;
      const run = thread.running;
      thread.running = null;
      if (run !== null && run.id === message.id && !run.dropped) this.answer(run, message);
      this.pump();
    });
    worker.on('error', (error) => this.fail(errorMessage(error)));
    worker.on('messageerror', (error) => this.fail(errorMessage(error)));
    worker.on('exit', (code) => {
      if (this.threads.includes(thread)) this.fail(`exited with code ${code}`);
    });
    // A pool waiting on nothing never holds the process open on the way out.
    worker.unref();
    this.threads.push(thread);
    return thread;
  }

  /** A job that threw on its worker would throw anywhere: it is said and answered with nothing. */
  private answer(run: Run, message: HuntWorkDone): void {
    if ('error' in message) {
      this.say(t('notices.huntPlans.jobFailed', { kind: run.job.kind, error: message.error }));
      run.done(null);
      return;
    }
    run.done(message.answer);
  }

  /** Every job, the ones in hand included, to the fallback from now on; said once. */
  private fail(why: string): void {
    if (this.fallback !== null || this.disposed) return;
    const fallback = this.fallbackOf();
    this.fallback = fallback;
    this.say(t('notices.huntPlans.workerFailed', { error: why }));
    const owed = [
      ...this.threads.flatMap((thread) => (thread.running === null ? [] : [thread.running])),
      ...this.waiting
    ];
    for (const thread of this.threads) void thread.worker.terminate();
    this.threads.length = 0;
    this.waiting.length = 0;
    for (const run of owed) {
      if (run.dropped) continue;
      run.dropMoved = fallback.run(run.job, (answer) => {
        if (!run.dropped) run.done(answer);
      });
    }
  }
}
