/**
 * A worker thread that runs the hunting planner's jobs (`huntPool.ts`): one
 * job per message, run to its end on this thread's own bench (`HuntBench`),
 * which reads the realm file's tables itself and keeps the last. Answered
 * with the job's id, or with the error a job that threw gave.
 */
import { parentPort } from 'node:worker_threads';

import { finish } from '../../shared/huntMath';
import { errorMessage } from '../../shared/values';
import { HuntBench, type HuntAnswer, type HuntJob } from './huntBench';

/** One job to run. */
export interface HuntWork {
  readonly id: number;
  readonly job: HuntJob;
}

/** What comes back for one job. */
export type HuntWorkDone =
  | { readonly id: number; readonly answer: HuntAnswer }
  | { readonly id: number; readonly error: string };

const bench = new HuntBench();

parentPort?.on('message', (work: HuntWork) => {
  let done: HuntWorkDone;
  try {
    done = { id: work.id, answer: finish(bench.steps(work.job)) };
  } catch (error) {
    done = { id: work.id, error: errorMessage(error) };
  }
  parentPort?.postMessage(done);
});
