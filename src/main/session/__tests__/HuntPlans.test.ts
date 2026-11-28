import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { readHuntCharacter } from '../../../shared/huntCharacter';
import type { HuntFound, HuntMembers, HuntSearchProgress } from '../../../shared/huntPlan';
import { NO_HUNT_REALM } from '../../../shared/huntRealm';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { asHuntSaved, NO_HUNT_SAVED, type HuntSaved } from '../../../shared/huntSaved';
import type { RoomId } from '../../../shared/world';
import type { HuntAnswer, HuntJob, HuntRunner } from '../../app/huntBench';
import { t } from '../../app/i18n';
import { setTuning } from '../../app/tuning';
import type { BuiltHunt, BuiltHuntLair } from '../../world/huntIndex';
import type { ShelfLap } from '../../world/huntLoops';
import { HuntPlans, type HuntPlansParts } from '../HuntPlans';

const lair = (g: string, rs: RoomId[]): BuiltHuntLair => ({
  g,
  name: g,
  mobs: [],
  n: rs.length,
  delay: 3,
  walk: 2,
  maxes: [],
  delays: [],
  rs,
  names: [],
  near: []
});

/** A realm of three lair places: the first two a room each, the third behind a door. */
const TABLES: BuiltHunt = {
  rules: 'gmud',
  classes: [],
  races: [],
  items: [],
  monsters: [],
  spells: {},
  lairs: [lair('1-1-1', ['1/1']), lair('1-2-2', ['1/2']), lair('1-3-3', ['1/3'])]
};

/** A pool that holds each job until the test answers it, and counts what was dropped. */
class HeldRunner implements HuntRunner {
  readonly asked: Array<{ job: HuntJob; done: (answer: HuntAnswer | null) => void }> = [];
  readonly dropped: HuntJob[] = [];

  run(job: HuntJob, done: (answer: HuntAnswer | null) => void): () => void {
    // The tables are answered at once, as a worker that has read the file does.
    if (job.kind === 'tables') {
      queueMicrotask(() => done({ kind: 'tables', reply: job.file === 'bare' ? null : TABLES }));
      return () => undefined;
    }
    this.asked.push({ job, done });
    return () => this.dropped.push(job);
  }

  of<K extends HuntJob['kind']>(kind: K): Array<Extract<HuntJob, { kind: K }>> {
    return this.asked.flatMap(({ job }) =>
      job.kind === kind ? [job as Extract<HuntJob, { kind: K }>] : []
    );
  }
}

const turn = (): Promise<void> => new Promise((done) => setImmediate(done));

const members: HuntMembers = [
  { name: 'Festus', char: { ...readHuntCharacter(null), level: 20 }, gear: { head: 12 } }
];
const scope = { excluded: [], noLimited: false };

function planner(over: Partial<HuntPlansParts> = {}) {
  const runner = new HeldRunner();
  const said: string[] = [];
  /** Each activity record, with the document the book held when it was written. */
  const recorded: { text: string; written: HuntSaved }[] = [];
  const progress: HuntSearchProgress[] = [];
  const book = { saved: NO_HUNT_SAVED, save: (saved: HuntSaved) => void (book.saved = saved) };
  const plans = new HuntPlans({
    runner,
    file: () => 'paradigm',
    laps: () => Promise.resolve([]),
    character: () => EMPTY_CHARACTER,
    reach: { reachNow: () => new Map(), reachKey: () => 'k', reachAt: () => new Map() },
    saved: () => book,
    progress: (one) => progress.push(one),
    say: (message) => said.push(message),
    record: (text) => recorded.push({ text, written: book.saved }),
    ...over
  });
  return { plans, runner, said, recorded, progress, book };
}

describe("one character's hunting planner", () => {
  it('answers a character with no realm file, or a file with no tables, with the saved characters alone', async () => {
    const none = planner({ file: () => null });
    expect(await none.plans.realm()).toEqual(NO_HUNT_REALM);
    expect(await none.plans.evaluate({ members, rounds: 300 })).toBeNull();
    expect(none.runner.asked).toEqual([]);
    const bare = planner({ file: () => 'bare' });
    expect(await bare.plans.realm()).toEqual(NO_HUNT_REALM);
  });

  it('answers without loops while their laps are planned, and with them once they are', async () => {
    let planned: (laps: readonly ShelfLap[]) => void = () => undefined;
    const laps = new Promise<readonly ShelfLap[]>((done) => (planned = done));
    const { plans, runner } = planner({ laps: () => laps });
    const first = await plans.realm();
    expect(first.planning).toBe(true);
    expect(first.data?.loops).toEqual([]);
    expect(first.data?.lairs.map((one) => one.lw)).toEqual([0, 0, 0]);
    void plans.evaluate({ members, rounds: 300 });

    planned([{ name: 'Ring', file: 'RING.mp', lap: { rooms: ['1/1', '1/2', '9/9'], steps: 12 } }]);
    await turn();
    const later = await plans.realm();
    expect(later.planning).toBe(false);
    expect(later.data?.loops).toEqual([
      { name: 'Ring', file: 'RING.mp', steps: 12, groups: { '1-1-1': 1, '1-2-2': 1 } }
    ]);
    expect(later.data?.lairs.map((one) => one.lw)).toEqual([6, 6, 0]);
    // An ask after the loops came is priced over them, under another stamp.
    void plans.evaluate({ members, rounds: 300 });
    const [before, after] = runner.of('evaluate');
    expect(before?.shelf.loops).toEqual([]);
    expect(after?.shelf.loops).toEqual(later.data?.loops);
    expect(after?.shelf.stamp).not.toBe(before?.shelf.stamp);
  });

  it('says laps that could not be planned and answers with no loops', async () => {
    const { plans, said } = planner({ laps: () => Promise.reject(new Error('no route worker')) });
    await plans.realm();
    await turn();
    const realm = await plans.realm();
    expect(realm.planning).toBe(false);
    expect(realm.data?.loops).toEqual([]);
    expect(said).toHaveLength(1);
  });

  it('prices the same ask once, and asks again for one that was never answered', async () => {
    const { plans, runner } = planner();
    const ask = { members, rounds: 300 };
    const first = plans.evaluate(ask);
    const again = plans.evaluate({ members, rounds: 300 });
    expect(runner.of('evaluate')).toHaveLength(1);
    runner.asked[0]?.done({ kind: 'evaluate', reply: { lairs: [], loops: [] } });
    expect(await first).toEqual({ lairs: [], loops: [] });
    expect(await again).toEqual({ lairs: [], loops: [] });
    // Kept: asked a third time, nothing runs.
    expect(await plans.evaluate(ask)).toEqual({ lairs: [], loops: [] });
    expect(runner.of('evaluate')).toHaveLength(1);

    const other = plans.evaluate({ members, rounds: 900 });
    runner.asked[1]?.done(null);
    expect(await other).toBeNull();
    void plans.evaluate({ members, rounds: 900 });
    expect(runner.of('evaluate')).toHaveLength(3);
  });

  it('drops the evaluation asked longest ago once more are kept than `plansKept`', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      hunting: { ...DEFAULT_INTERNAL.tuning.hunting, plansKept: 1 }
    });
    const { plans, runner } = planner();
    const older = plans.evaluate({ members, rounds: 300 });
    const newer = plans.evaluate({ members, rounds: 900 });
    expect(await older).toBeNull();
    expect(runner.dropped).toHaveLength(1);
    // Positive control: the one kept is answered.
    runner.asked[1]?.done({ kind: 'evaluate', reply: { lairs: [], loops: [] } });
    expect(await newer).toEqual({ lairs: [], loops: [] });
    setTuning(DEFAULT_INTERNAL.tuning);
  });

  it('answers a kind of ask its own answer, never another kind', async () => {
    const { plans, runner } = planner();
    const swaps = plans.swaps({ members, rounds: 300, lair: '1-1-1', ...scope });
    runner.asked[0]?.done({ kind: 'score', reply: [] });
    expect(await swaps).toBeNull();
  });

  it('drops the swaps still running when newer ones are asked, and answers them null', async () => {
    const { plans, runner } = planner();
    const older = plans.swaps({ members, rounds: 300, lair: '1-1-1', ...scope });
    const newer = plans.swaps({ members, rounds: 300, lair: '1-2-2', ...scope });
    expect(await older).toBeNull();
    expect(runner.dropped.map((job) => job.kind)).toEqual(['swaps']);
    // A search is another kind of ask and replaces neither.
    const search = plans.search({ members, lair: '1-1-1', quick: true, ...scope });
    const found: HuntFound = { lair: '1-1-1', gear: {}, score: 9, evals: 4 };
    runner.asked[2]?.done({ kind: 'search', reply: found });
    runner.asked[1]?.done({ kind: 'swaps', reply: { baseScore: 5, slots: [] } });
    expect(await newer).toEqual({ baseScore: 5, slots: [] });
    expect(await search).toEqual(found);
    expect(runner.dropped).toHaveLength(1);
  });

  it('searches a pool quickly, lair by lair, then the best four in full from the gear found', async () => {
    const { plans, runner, progress } = planner();
    const pool = ['a', 'b', 'c', 'd', 'e', 'f'];
    const all = plans.searchAll({ members, pool, ...scope });
    const quick = runner.of('search');
    expect(quick.map((job) => [job.ask.lair, job.ask.quick])).toEqual(pool.map((g) => [g, true]));
    // `c` pays nothing, `f` is not found; the others score by their place, `e` best.
    const scores: Record<string, number> = { a: 10, b: 20, c: 0.5, d: 30, e: 40 };
    for (const { job, done } of [...runner.asked].reverse()) {
      if (job.kind !== 'search') continue;
      const score = scores[job.ask.lair];
      const reply =
        score === undefined ? null : { lair: job.ask.lair, gear: { head: score }, score, evals: 3 };
      done({ kind: 'search', reply });
    }
    await turn();
    expect(progress.map((one) => one.lair)).toEqual(['f', 'e', 'd', 'c', 'b', 'a']);
    expect(progress.map((one) => one.done)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(progress.every((one) => one.of === 6)).toBe(true);

    const full = runner.of('search').slice(pool.length);
    expect(full.map((job) => [job.ask.lair, job.ask.quick, job.ask.members[0].gear])).toEqual([
      ['e', false, { head: 40 }],
      ['d', false, { head: 30 }],
      ['b', false, { head: 20 }],
      ['a', false, { head: 10 }]
    ]);
    // The full searches come back in another order, and one finds nothing.
    const finals: Record<string, number | null> = { e: 41, d: 55, b: null, a: 12 };
    for (const { job, done } of runner.asked.slice(pool.length)) {
      if (job.kind !== 'search') continue;
      const score = finals[job.ask.lair] ?? null;
      done({
        kind: 'search',
        reply: score === null ? null : { lair: job.ask.lair, gear: {}, score, evals: 9 }
      });
    }
    expect((await all)?.map((one) => [one.lair, one.score])).toEqual([
      ['d', 55],
      ['e', 41],
      ['a', 12]
    ]);
  });

  it('drops every search of a pool when a newer pool is asked', async () => {
    const { plans, runner, progress } = planner();
    const older = plans.searchAll({ members, pool: ['a', 'b'], ...scope });
    const newer = plans.searchAll({ members, pool: ['c'], ...scope });
    expect(await older).toBeNull();
    expect(runner.dropped.map((job) => (job.kind === 'search' ? job.ask.lair : ''))).toEqual([
      'a',
      'b'
    ]);
    runner.asked[2]?.done({ kind: 'search', reply: null });
    // Positive control: the newer pool is answered, and only its lair was said.
    expect(await newer).toEqual([]);
    expect(progress).toEqual([{ done: 1, of: 1, lair: 'c' }]);
  });

  it('lists the lair places the character cannot walk to, each with the level that opens it', async () => {
    const standing: CharacterState = {
      ...EMPTY_CHARACTER,
      room: { ...EMPTY_CHARACTER.room, map: 1, number: 1 },
      progress: { ...EMPTY_CHARACTER.progress, level: 10 }
    };
    const swept: number[] = [];
    let key = 'k';
    const { plans } = planner({
      character: () => standing,
      reach: {
        reachNow: () => new Map([['1/1', 0]]),
        reachKey: () => key,
        // `1/2` opens at level 14; `1/3` at none.
        reachAt: (_from, level) => {
          swept.push(level);
          return new Map<RoomId, number>(level >= 14 ? [['1/2', 3]] : []);
        }
      }
    });
    expect((await plans.realm()).unreached).toEqual([
      { g: '1-2-2', opens: 14 },
      { g: '1-3-3', opens: null }
    ]);
    // Kept while what decides a way holds, and swept again once it moves.
    const sweeps = swept.length;
    expect(sweeps).toBeGreaterThan(0);
    await plans.realm();
    expect(swept).toHaveLength(sweeps);
    key = 'k2';
    await plans.realm();
    expect(swept.length).toBeGreaterThan(sweeps);
  });

  it('says nothing of reach while the room is not known, and has no character before a sheet', async () => {
    const { plans } = planner();
    const realm = await plans.realm();
    expect(realm.unreached).toBeNull();
    expect(realm.self).toBeNull();
  });

  it('keeps the saved characters, and says a save with no realm to keep them against', async () => {
    const saved: HuntSaved = { ...NO_HUNT_SAVED, savedAt: 5, rounds: 900 };
    const kept = planner();
    expect(kept.plans.save(saved)).toBe(true);
    expect(kept.book.saved).toBe(saved);
    expect((await kept.plans.realm()).saved).toBe(saved);
    const none = planner({ saved: () => undefined });
    expect(none.plans.save(saved)).toBe(false);
    expect(none.said).toHaveLength(1);
  });

  it('records a save before it is written, by name and kind of change and never a figure', () => {
    const { plans, recorded, book } = planner();
    const festus = asHuntSaved({
      ...NO_HUNT_SAVED,
      savedAt: 1,
      chars: [
        {
          id: 'c1',
          name: 'Festus',
          guessed: false,
          char: {
            level: 55,
            cls: 1,
            race: 1,
            base: { str: 150, agi: 1, int: 1, wil: 1, hea: 1, chm: 1 },
            hp: 853
          },
          sets: [{ name: 'Wearing now', gear: { head: 12 } }],
          active: 0,
          party: [],
          excluded: [],
          noLimited: false,
          lair: null,
          loop: null
        }
      ]
    });
    if (festus === null) throw new Error('the fixture is not a saved document');
    expect(plans.save(festus)).toBe(true);
    expect(recorded).toHaveLength(1);
    // Before the write: the book still held the old document when the record was made.
    expect(recorded[0]?.written).toBe(NO_HUNT_SAVED);
    expect(recorded[0]?.text).toBe(
      t('notices.huntPlans.saving', {
        changes: t('notices.huntPlans.change.added', { name: 'Festus' })
      })
    );
    const [char] = festus.chars;
    if (char === undefined) throw new Error('the fixture holds no character');
    const edited: HuntSaved = {
      ...festus,
      kind: 'lairs',
      chars: [{ ...char, name: 'Fester', sets: [{ name: 'Wearing now', gear: { head: 13 } }] }]
    };
    plans.save(edited);
    expect(recorded[1]?.text).toContain(
      t('notices.huntPlans.change.renamed', { name: 'Fester', was: 'Festus' })
    );
    expect(recorded[1]?.text).toContain(t('notices.huntPlans.change.gear', { name: 'Fester' }));
    expect(recorded[1]?.text).toContain(t('notices.huntPlans.change.card'));
    // The positive control above shows a record is made; no figure of the sheet or gear is in any.
    expect(recorded.map((one) => one.text).join(' ')).not.toMatch(/853|150|\b1[23]\b/);
    expect(book.saved).toBe(edited);
  });

  it('records nothing for a save with no realm, which is said instead', () => {
    const none = planner({ saved: () => undefined });
    expect(none.plans.save(NO_HUNT_SAVED)).toBe(false);
    expect(none.recorded).toEqual([]);
    expect(none.said).toHaveLength(1);
  });

  it('answers what is still running null once disposed, and everything after', async () => {
    const { plans, runner } = planner();
    const running = plans.evaluate({ members, rounds: 300 });
    plans.dispose();
    expect(await running).toBeNull();
    expect(runner.dropped).toHaveLength(1);
    expect(await plans.swaps({ members, rounds: 300, lair: '1-1-1', ...scope })).toBeNull();
    expect(await plans.realm()).toEqual(NO_HUNT_REALM);
  });
});
