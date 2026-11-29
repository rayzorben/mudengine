import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { finish } from '../../../shared/huntMath';
import {
  HuntBench,
  type HuntAnswer,
  type HuntJob,
  type HuntRunner,
  type HuntShelf
} from '../huntBench';
import { HuntPool } from '../huntPool';
import { HuntSlices } from '../huntSlices';
import { NO_HUNT_EXTRA } from '../../world/huntLoops';
import { setTuning } from '../tuning';

/*
 * The pool against stand-in workers written here: one that answers each job
 * with its kind and the file it named, never answering a job for the file
 * `never`, one that answers every job with an error, and one that dies on its
 * first message. The jobs themselves are the bench's, held below on a file
 * that is not there and, with the shipped tables, by `HuntPlans.parity.test.ts`.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-hunt-pool-'));
const worker = (name: string, body: string): string => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `import { parentPort } from 'node:worker_threads';\n${body}\n`);
  return file;
};
const answering = worker(
  'answers.mjs',
  "parentPort.on('message', (m) => { if (m.job.file !== 'never') " +
    'parentPort.postMessage({ id: m.id, answer: { kind: m.job.kind, reply: null, file: m.job.file } }); });'
);
const refusing = worker(
  'refuses.mjs',
  "parentPort.on('message', (m) => parentPort.postMessage({ id: m.id, error: 'no such gear' }));"
);
const dying = worker(
  'dies.mjs',
  "parentPort.on('message', () => { throw new Error('worker fell over'); });"
);

const tables = (file: string): HuntJob => ({ kind: 'tables', file });
type Fallback = HuntRunner & { dispose(): void };
/** A fallback no test here reaches. */
const unused = (): Fallback => ({ run: () => () => undefined, dispose: () => undefined });
const answer = (pool: HuntPool | HuntSlices, job: HuntJob): Promise<HuntAnswer | null> =>
  new Promise((done) => pool.run(job, done));
const fileOf = (done: HuntAnswer | null): unknown =>
  done === null ? null : (done as HuntAnswer & { file?: string }).file;

describe("the hunting planner's pool", () => {
  const pools: HuntPool[] = [];
  const pool = (
    file: string,
    say: (message: string) => void = () => {},
    fallback: () => Fallback = unused
  ): HuntPool => {
    const made = new HuntPool(file, say, fallback);
    pools.push(made);
    return made;
  };
  afterEach(() => {
    for (const made of pools.splice(0)) made.dispose();
    setTuning(DEFAULT_INTERNAL.tuning);
  });

  it('answers each job from a worker, more jobs than workers included', async () => {
    const said: string[] = [];
    const made = pool(answering, (m) => said.push(m));
    const answers = await Promise.all(
      ['a', 'b', 'c', 'd', 'e', 'f'].map((f) => answer(made, tables(f)))
    );
    expect(answers.map(fileOf)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(said).toEqual([]);
  });

  it('never answers a job that was dropped, and frees the worker it held', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      hunting: { ...DEFAULT_INTERNAL.tuning.hunting, planThreads: 1 }
    });
    const made = pool(answering);
    const heard: unknown[] = [];
    // Held by the one worker for good: the stand-in never answers this file.
    const drop = made.run(tables('never'), (done) => heard.push(done));
    const queued = made.run(tables('queued'), (done) => heard.push(done));
    queued();
    drop();
    // Positive control: with one worker, a job asked after is answered only once the first let go of it.
    expect(fileOf(await answer(made, tables('after')))).toBe('after');
    expect(heard).toEqual([]);
  });

  it('says a job that threw on its worker and answers it with nothing', async () => {
    const said: string[] = [];
    const made = pool(refusing, (m) => said.push(m));
    expect(await answer(made, tables('a'))).toBeNull();
    expect(said).toHaveLength(1);
  });

  it('says a failed worker once and hands every job to the fallback', async () => {
    const said: string[] = [];
    const handed: string[] = [];
    const fallback = {
      run: (job: HuntJob, done: (answer: HuntAnswer | null) => void) => {
        handed.push(job.kind === 'tables' ? job.file : job.shelf.file);
        setImmediate(() => done({ kind: 'tables', reply: null, old: false }));
        return () => undefined;
      },
      dispose: () => undefined
    };
    const made = pool(
      dying,
      (m) => said.push(m),
      () => fallback
    );
    const first = await answer(made, tables('a'));
    const second = await answer(made, tables('b'));
    expect([first, second]).toEqual([
      { kind: 'tables', reply: null, old: false },
      { kind: 'tables', reply: null, old: false }
    ]);
    expect(handed).toEqual(['a', 'b']);
    expect(said).toHaveLength(1);
  });

  it('answers nothing once disposed', async () => {
    const made = pool(answering);
    made.dispose();
    const heard: unknown[] = [];
    made.run(tables('a'), (done) => heard.push(done));
    // Positive control: a live pool answers in this time.
    await answer(pool(answering), tables('b'));
    expect(heard).toEqual([]);
  });
});

describe("the hunting planner's jobs on main", () => {
  const shelf: HuntShelf = {
    file: path.join(dir, 'no-such-realm.jsonl.gz'),
    loops: [],
    extra: NO_HUNT_EXTRA,
    stamp: 1
  };
  const members = [] as never;
  const jobs: HuntJob[] = [
    { kind: 'tables', file: shelf.file },
    { kind: 'evaluate', shelf, ask: { members, rounds: 300 } },
    {
      kind: 'swaps',
      shelf,
      ask: { members, rounds: 300, lair: '1-1-1', excluded: [], noLimited: false }
    },
    {
      kind: 'search',
      shelf,
      ask: { members, lair: '1-1-1', quick: true, excluded: [], noLimited: false }
    },
    { kind: 'score', shelf, ask: { members, rounds: 300, spot: { lair: '1-1-1' }, gears: [] } }
  ];

  it('answers every kind of job with its own kind, with nothing for a file that has no tables', () => {
    const bench = new HuntBench();
    for (const job of jobs) {
      expect(finish(bench.steps(job))).toEqual(
        job.kind === 'tables'
          ? { kind: job.kind, reply: null, old: false }
          : { kind: job.kind, reply: null }
      );
    }
  });

  it('runs a job in slices and answers it, and never one that was dropped', async () => {
    const slices = new HuntSlices(() => {});
    const heard: unknown[] = [];
    const drop = slices.run(jobs[1]!, (done) => heard.push(done));
    drop();
    // Positive control: the job asked after it is answered.
    expect(await answer(slices, jobs[0]!)).toEqual({ kind: 'tables', reply: null, old: false });
    expect(heard).toEqual([]);
    slices.dispose();
  });

  it('says a job of no known kind and answers it with nothing', async () => {
    const said: string[] = [];
    const slices = new HuntSlices((m) => said.push(m));
    const unknown = { kind: 'guess', file: shelf.file } as unknown as HuntJob;
    expect(await answer(slices, unknown)).toBeNull();
    expect(said).toHaveLength(1);
    slices.dispose();
  });
});
