/**
 * The hunting planner's jobs run on the thread that asked, in slices of
 * `hunting.planSliceMs`, so the socket's thread is handed back between them:
 * where a pool's jobs go once a worker has failed (`huntPool.ts`). One job at
 * a time, in the order asked. The realm file's tables are read here once a
 * file, in one piece (63 ms for Paradigm's, 2026-11-28).
 */
import { errorMessage } from '../../shared/values';
import { HuntBench, type HuntAnswer, type HuntJob, type HuntRunner } from './huntBench';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';

interface Run {
  readonly job: HuntJob;
  readonly done: (answer: HuntAnswer | null) => void;
  steps: Generator<void, HuntAnswer> | null;
  dropped: boolean;
}

export class HuntSlices implements HuntRunner {
  private readonly bench = new HuntBench();
  private readonly runs: Run[] = [];
  private slice: NodeJS.Immediate | null = null;

  constructor(private readonly say: (message: string) => void) {}

  run(job: HuntJob, done: (answer: HuntAnswer | null) => void): () => void {
    const run: Run = { job, done, steps: null, dropped: false };
    this.runs.push(run);
    this.schedule();
    return () => {
      run.dropped = true;
    };
  }

  /** Drops every job and the slice waiting to start. */
  dispose(): void {
    for (const run of this.runs) run.dropped = true;
    this.runs.length = 0;
    if (this.slice !== null) clearImmediate(this.slice);
    this.slice = null;
  }

  private schedule(): void {
    if (this.slice !== null || this.runs.length === 0) return;
    this.slice = setImmediate(() => {
      this.slice = null;
      this.work();
    });
  }

  /** Runs steps until the slice is spent, a job part way carried into the next one. */
  private work(): void {
    const began = performance.now();
    const budget = tuning().hunting.planSliceMs;
    const spent = (): boolean => performance.now() - began >= budget;
    while (this.runs.length > 0 && !spent()) {
      const run = this.runs[0]!;
      if (run.dropped) {
        this.runs.shift();
        continue;
      }
      const answer = this.advance(run, spent);
      if (answer === undefined) break;
      this.runs.shift();
      run.done(answer);
    }
    this.schedule();
  }

  /** The job's answer, null where it threw, which is said; undefined while it has steps left. */
  private advance(run: Run, spent: () => boolean): HuntAnswer | null | undefined {
    try {
      run.steps ??= this.bench.steps(run.job);
      for (;;) {
        const step = run.steps.next();
        if (step.done) return step.value;
        if (spent()) return undefined;
      }
    } catch (error) {
      this.say(
        t('notices.huntPlans.jobFailed', { kind: run.job.kind, error: errorMessage(error) })
      );
      return null;
    }
  }
}
