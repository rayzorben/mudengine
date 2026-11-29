/**
 * The hunting planner's jobs and how each is answered from a realm file's
 * tables (`huntTablesRead`) and the loops it is sent, as steps (`huntWork.ts`).
 * The worker (`huntWorker.ts`) runs a job to its end; main, once a worker has
 * failed, runs one a slice at a time (`HuntSlices`). A bench keeps the last
 * file's tables and the data for the last shelf it was sent, so a run of jobs
 * over one shelf reads and joins them once.
 */
import type { HuntData, HuntLoop } from '../../shared/huntData';
import type { HuntSwaps } from '../../shared/huntGear';
import type {
  HuntEvaluateAsk,
  HuntEvaluateReply,
  HuntFound,
  HuntScoreAsk,
  HuntScored,
  HuntSearchAsk,
  HuntSwapsAsk
} from '../../shared/huntPlan';
import { evaluated, scored, searched, swapped } from '../../shared/huntWork';
import type { BuiltHunt } from '../world/huntIndex';
import { huntDataOf, type HuntExtra } from '../world/huntLoops';
import { huntTablesRead, type HuntTablesRead } from '../world/huntTables';

/**
 * The realm file, the loops and what the session learned (`HuntExtra`) a job
 * is answered over. `stamp` names the loops and the extra: it moves when
 * either does.
 */
export interface HuntShelf {
  readonly file: string;
  readonly loops: readonly HuntLoop[];
  readonly extra: HuntExtra;
  readonly stamp: number;
}

export type HuntJob =
  | { readonly kind: 'tables'; readonly file: string }
  | { readonly kind: 'evaluate'; readonly shelf: HuntShelf; readonly ask: HuntEvaluateAsk }
  | { readonly kind: 'swaps'; readonly shelf: HuntShelf; readonly ask: HuntSwapsAsk }
  | { readonly kind: 'search'; readonly shelf: HuntShelf; readonly ask: HuntSearchAsk }
  | { readonly kind: 'score'; readonly shelf: HuntShelf; readonly ask: HuntScoreAsk };

/**
 * A job's answer, tagged with its kind. A null reply is a file with no
 * tables, or an ask naming a lair or loop it lacks; `old` is a file with none
 * because it was converted before the tables' format.
 */
export type HuntAnswer =
  | { readonly kind: 'tables'; readonly reply: BuiltHunt | null; readonly old: boolean }
  | { readonly kind: 'evaluate'; readonly reply: HuntEvaluateReply | null }
  | { readonly kind: 'swaps'; readonly reply: HuntSwaps | null }
  | { readonly kind: 'search'; readonly reply: HuntFound | null }
  | { readonly kind: 'score'; readonly reply: readonly HuntScored[] | null };

/**
 * What runs the planner's jobs. Declared here and not in `src/shared/`: a
 * job's answer carries the realm's tables as main reads them (`BuiltHunt`).
 */
export interface HuntRunner {
  /**
   * Runs one job and hands `done` its answer, or null where the job could
   * not be run, which is said. Returns what drops it: a dropped job is never
   * answered, and the thread it held is free for the next.
   */
  run(job: HuntJob, done: (answer: HuntAnswer | null) => void): () => void;
}

export class HuntBench {
  private tables: { readonly file: string; readonly read: HuntTablesRead } | null = null;
  private joined: {
    readonly file: string;
    readonly stamp: number;
    readonly data: HuntData;
  } | null = null;

  /** The job as steps, a lair group priced or a gear set scored a step. */
  *steps(job: HuntJob): Generator<void, HuntAnswer> {
    switch (job.kind) {
      case 'tables': {
        const { tables, old } = this.tablesIn(job.file);
        return { kind: 'tables', reply: tables, old };
      }
      case 'evaluate': {
        const data = this.dataFor(job.shelf);
        return { kind: 'evaluate', reply: data === null ? null : yield* evaluated(data, job.ask) };
      }
      case 'swaps': {
        const data = this.dataFor(job.shelf);
        return { kind: 'swaps', reply: data === null ? null : yield* swapped(data, job.ask) };
      }
      case 'search': {
        const data = this.dataFor(job.shelf);
        return { kind: 'search', reply: data === null ? null : yield* searched(data, job.ask) };
      }
      case 'score': {
        const data = this.dataFor(job.shelf);
        return { kind: 'score', reply: data === null ? null : yield* scored(data, job.ask) };
      }
      default: {
        const exhausted: never = job;
        throw new Error(`A hunting job of no known kind: ${JSON.stringify(exhausted)}`);
      }
    }
  }

  private tablesIn(file: string): HuntTablesRead {
    if (this.tables?.file !== file) this.tables = { file, read: huntTablesRead(file) };
    return this.tables.read;
  }

  private dataFor(shelf: HuntShelf): HuntData | null {
    const held = this.joined;
    if (held !== null && held.file === shelf.file && held.stamp === shelf.stamp) return held.data;
    const built = this.tablesIn(shelf.file).tables;
    if (built === null) return null;
    const data = huntDataOf(built, shelf.loops, shelf.extra);
    this.joined = { file: shelf.file, stamp: shelf.stamp, data };
    return data;
  }
}
