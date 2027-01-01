import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { readHuntCharacter } from '../../../shared/huntCharacter';
import {
  hydrate,
  type HuntEvaluateReply,
  type HuntFound,
  type HuntMembers,
  type HuntSearchProgress
} from '../../../shared/huntPlan';
import { NO_HUNT_REALM } from '../../../shared/huntRealm';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { asHuntSaved, NO_HUNT_SAVED, type HuntSaved } from '../../../shared/huntSaved';
import { errorMessage } from '../../../shared/values';
import type { RoomId } from '../../../shared/world';
import type { HuntAnswer, HuntJob, HuntRunner } from '../../world/huntBench';
import { t } from '../../app/i18n';
import { setTuning } from '../../app/tuning';
import type { BuiltHunt, BuiltHuntLair } from '../../world/huntIndex';
import { NO_HUNT_EXTRA, type HuntExtra, type ShelfLap } from '../../world/huntLoops';
import { seenLair } from '../../world/huntOneRoom';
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
      queueMicrotask(() =>
        done({
          kind: 'tables',
          reply: job.file === 'bare' || job.file === 'old' ? null : TABLES,
          old: job.file === 'old'
        })
      );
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
    knowsSmash: () => false,
    runner,
    file: () => 'paradigm',
    laps: () => Promise.resolve([]),
    extra: () => NO_HUNT_EXTRA,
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

    planned([
      {
        name: 'Ring',
        file: 'RING.mp',
        lap: { rooms: ['1/1', '1/2', '9/9'], steps: 12 },
        loop: { name: 'Ring', stops: [] }
      }
    ]);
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

  it('gives the thread back between sweeps, and answers unknown where the reach moved under them', async () => {
    const standing: CharacterState = {
      ...EMPTY_CHARACTER,
      room: { ...EMPTY_CHARACTER.room, map: 1, number: 1 },
      progress: { ...EMPTY_CHARACTER.progress, level: 10 }
    };
    let swept = 0;
    let key = 'k';
    const { plans } = planner({
      character: () => standing,
      reach: {
        reachNow: () => new Map([['1/1', 0]]),
        reachKey: () => key,
        reachAt: (_from, level) => {
          swept += 1;
          return new Map<RoomId, number>(level >= 14 ? [['1/2', 3]] : []);
        }
      }
    });
    const asked = plans.realm();
    // Until the first sweep is made, then one turn at a time: other work runs between two sweeps.
    while (swept === 0) await new Promise<void>((next) => setImmediate(next));
    expect(swept).toBe(1);
    await new Promise<void>((next) => setImmediate(next));
    const second = swept;
    expect(second).toBeLessThanOrEqual(2);
    // Other gear now: what was swept is for a character that no longer stands here.
    key = 'k2';
    expect((await asked).unreached).toBeNull();
    expect(swept).toBe(second);
    expect((await plans.realm()).unreached).toEqual([
      { g: '1-2-2', opens: 14 },
      { g: '1-3-3', opens: null }
    ]);
  });

  /* The survey leaves such a loop out of a hunt by the same test (`lapInReach`), so the card calls it shut. */
  it('names the loops whose lap crosses a room the character cannot walk to', async () => {
    const standing: CharacterState = {
      ...EMPTY_CHARACTER,
      room: { ...EMPTY_CHARACTER.room, map: 1, number: 1 }
    };
    const lap = (name: string, rooms: RoomId[]): ShelfLap => ({
      name,
      file: '',
      lap: { rooms, steps: rooms.length },
      loop: { name, stops: [] }
    });
    const laps = [lap('Round', ['1/1', '1/2']), lap('Through', ['1/1', '9/9', '1/2'])];
    const { plans } = planner({
      character: () => standing,
      laps: () => Promise.resolve(laps),
      reach: {
        reachNow: () =>
          new Map([
            ['1/1', 0],
            ['1/2', 1]
          ]),
        reachKey: () => 'k',
        reachAt: () => new Map()
      }
    });
    await plans.realm();
    await turn();
    const realm = await plans.realm();
    // Positive control: both loops are on the shelf, and both walk the same two lairs.
    expect(realm.data?.loops.map((loop) => loop.name)).toEqual(['Round', 'Through']);
    expect(realm.loopsShut).toEqual(['Through']);
  });

  it('says nothing of reach while the room is not known, and has no character before a sheet', async () => {
    const { plans } = planner();
    const realm = await plans.realm();
    expect(realm.unreached).toBeNull();
    expect(realm.loopsShut).toBeNull();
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

  it('prices over what the session has learned, under a new stamp only when its content moved', async () => {
    const arena = (): HuntExtra => ({
      lairs: [seenLair({ map: 4, room: 44, name: 'Newhaven Arena' }, [3], 1.5)],
      delays: { '1-2-2': 2.5, '1-1-1': 4 }
    });
    let extra: HuntExtra = NO_HUNT_EXTRA;
    // One list of laps, as `SessionLaps` keeps one, planned and taken up first: only the extra moves the stamp below.
    const laps: readonly ShelfLap[] = [];
    const { plans, runner } = planner({ extra: () => extra, laps: () => Promise.resolve(laps) });
    await plans.realm();
    await turn();
    expect((await plans.realm()).data?.lairs.map((one) => one.g)).toEqual([
      '1-1-1',
      '1-2-2',
      '1-3-3'
    ]);
    void plans.evaluate({ members, rounds: 300 });

    extra = arena();
    const learned = (await plans.realm()).data;
    expect(learned?.lairs.map((one) => one.g)).toEqual(['1-1-1', '1-2-2', '1-3-3', 'seen-4-44']);
    expect(learned?.lairs.map((one) => one.delay)).toEqual([4, 2.5, 3, 1.5]);
    void plans.evaluate({ members, rounds: 300 });
    const [before, after] = runner.of('evaluate');
    expect(before?.shelf.extra).toBe(NO_HUNT_EXTRA);
    expect(after?.shelf.extra).toEqual(arena());
    expect(after?.shelf.stamp).not.toBe(before?.shelf.stamp);

    // The same content made again, its delays in another order: the same shelf, and nothing is asked again.
    extra = { lairs: arena().lairs, delays: { '1-1-1': 4, '1-2-2': 2.5 } };
    expect((await plans.realm()).data).toBe(learned);
    void plans.evaluate({ members, rounds: 300 });
    expect(runner.of('evaluate')).toHaveLength(2);
    // Positive control: a refill timed anew is another shelf.
    extra = { ...arena(), delays: { '1-1-1': 5 } };
    expect((await plans.realm()).data).not.toBe(learned);
    void plans.evaluate({ members, rounds: 300 });
    expect(runner.of('evaluate')).toHaveLength(3);
    expect(runner.of('evaluate')[2]?.shelf.stamp).not.toBe(after?.shelf.stamp);
  });

  it('says once that a world file from an older version must be converted again', async () => {
    const { plans, said } = planner({ file: () => 'old' });
    expect(await plans.realm()).toEqual(NO_HUNT_REALM);
    expect(await plans.realm()).toEqual(NO_HUNT_REALM);
    expect(said).toEqual([t('notices.huntPlans.oldWorld', { file: 'old' })]);
    // A file with no tables for another reason is not an older file.
    const bare = planner({ file: () => 'bare' });
    await bare.plans.realm();
    expect(bare.said).toEqual([]);
  });
});

describe('a character rated without waiting', () => {
  /** Tables that name the character's class, so its sheet can be read. */
  const CLASSED: BuiltHunt = {
    ...TABLES,
    classes: [{ n: 1, name: 'Paladin', combat: 3, wt: 9, at: 9, mag: 0, mlvl: 0, ab: [] }],
    races: [{ n: 1, name: 'Kang', ab: [] }]
  };
  /** Answers the tables with a class, and holds every other job. */
  class ClassedRunner extends HeldRunner {
    override run(job: HuntJob, done: (answer: HuntAnswer | null) => void): () => void {
      if (job.kind !== 'tables') return super.run(job, done);
      queueMicrotask(() => done({ kind: 'tables', reply: CLASSED, old: false }));
      return () => undefined;
    }
  }
  const festus = (over: Partial<CharacterState> = {}): CharacterState => ({
    ...EMPTY_CHARACTER,
    name: 'Festus',
    race: 'Kang',
    className: 'Paladin',
    progress: {
      ...EMPTY_CHARACTER.progress,
      level: 30,
      strength: 100,
      agility: 80,
      intellect: 60,
      willpower: 60,
      health: 90,
      charm: 50
    },
    // Listed, so the gear's share of the stats is known to be none.
    inventory: { ...EMPTY_CHARACTER.inventory, items: [], listedAt: 1 },
    ...over
  });
  const member = (name: string): CharacterState['party']['members'][number] => ({
    ...({} as CharacterState['party']['members'][number]),
    name,
    invited: false
  });
  // One list of laps, as `SessionLaps` keeps one: a new list each ask would be a new shelf each time.
  const laps: readonly ShelfLap[] = [];
  const rated = () => {
    const runner = new ClassedRunner();
    return { ...planner({ runner, laps: () => Promise.resolve(laps) }), runner };
  };

  it('has the character on the tab once stat and i are read, so the card rates it', async () => {
    const { plans } = planner({ runner: new ClassedRunner(), character: () => festus() });
    const realm = await plans.realm();
    // The six stats are the sheet's own with nothing worn, never NaN off a blank base.
    expect(realm.self).toMatchObject({
      name: 'Festus',
      char: { level: 30, cls: 1, race: 1, base: { str: 100, agi: 80, chm: 50 } },
      gear: {}
    });
    // With no inventory listed the gear's share of the stats is not known, and there is none yet.
    const unlisted = planner({
      runner: new ClassedRunner(),
      character: () => festus({ inventory: EMPTY_CHARACTER.inventory })
    });
    expect((await unlisted.plans.realm()).self?.char.base.str ?? null).not.toBeNaN();
  });

  it('says why no rating can be made', async () => {
    expect(planner({ file: () => null }).plans.rated(festus())).toEqual({
      kind: 'none',
      why: 'no-world'
    });
    const bare = planner({ file: () => 'bare' });
    // The file is still being read.
    expect(bare.plans.rated(festus())).toEqual({ kind: 'pending' });
    await turn();
    expect(bare.plans.rated(festus())).toEqual({ kind: 'none', why: 'old-world' });
    const unread = rated();
    unread.plans.rated(EMPTY_CHARACTER);
    await turn();
    unread.plans.rated(EMPTY_CHARACTER);
    await turn();
    expect(unread.plans.rated(EMPTY_CHARACTER)).toEqual({ kind: 'none', why: 'sheet-unread' });
  });

  it('starts the ask once, answers pending meanwhile, and then answers from what it kept', async () => {
    const { plans, runner } = rated();
    expect(plans.rated(festus())).toEqual({ kind: 'pending' });
    await turn();
    // The laps are taken up here, with no card having asked for the realm.
    expect(plans.rated(festus())).toEqual({ kind: 'pending' });
    await turn();
    expect(plans.rated(festus())).toEqual({ kind: 'pending' });
    expect(plans.rated(festus())).toEqual({ kind: 'pending' });
    expect(runner.of('evaluate')).toHaveLength(1);
    const [asked] = runner.asked.filter(({ job }) => job.kind === 'evaluate');
    asked?.done({ kind: 'evaluate', reply: { lairs: [], loops: [] } });
    await turn();
    const rating = plans.rated(festus());
    expect(rating).toMatchObject({ kind: 'rated', rated: ['Festus'], unrated: [], laps: [] });
    // Kept: the same character asks nothing more, and a stat raised is its own ask.
    plans.rated(festus());
    expect(runner.of('evaluate')).toHaveLength(1);
    const raised = festus();
    expect(plans.rated({ ...raised, progress: { ...raised.progress, strength: 110 } })).toEqual({
      kind: 'pending'
    });
    expect(runner.of('evaluate')).toHaveLength(2);
  });

  it('rates a party member off the saved character of its name, and names one with none', async () => {
    const { plans, runner, book } = rated();
    const char = { ...readHuntCharacter(null), level: 28 };
    book.saved = {
      ...NO_HUNT_SAVED,
      rounds: 700,
      chars: [
        {
          id: 'a',
          name: 'Soul',
          guessed: false,
          char,
          sets: [{ name: 'worn', gear: { head: 12 } }],
          active: 0,
          party: [],
          excluded: [],
          noLimited: false,
          lair: null,
          loop: null
        }
      ]
    };
    const base = festus();
    const state = festus({
      party: { ...base.party, members: [member('soul'), member('Yang')] }
    });
    plans.rated(state);
    await turn();
    plans.rated(state);
    await turn();
    expect(plans.rated(state)).toEqual({ kind: 'pending' });
    const [ask] = runner.of('evaluate');
    expect(ask?.ask.rounds).toBe(700);
    expect(ask?.ask.members.map((one) => one.name)).toEqual(['Festus', 'soul']);
    expect(ask?.ask.members[1]).toMatchObject({ char, gear: { head: 12 } });
    runner.asked
      .find(({ job }) => job.kind === 'evaluate')
      ?.done({ kind: 'evaluate', reply: { lairs: [], loops: [] } });
    await turn();
    expect(plans.rated(state)).toMatchObject({
      kind: 'rated',
      rated: ['Festus', 'soul'],
      unrated: ['Yang']
    });
  });

  /** `state` with strength raised to `strength`: the same character as another ask. */
  const raised = (strength: number): CharacterState => {
    const base = festus();
    return { ...base, progress: { ...base.progress, strength } };
  };
  /** A hunt that has taken up the tables and the laps, so the next `rated` starts its ask. */
  const ready = async () => {
    const made = rated();
    made.plans.rated(festus());
    await turn();
    made.plans.rated(festus());
    await turn();
    /** Answers every evaluation still held with `answer`. */
    const settle = async (answer: HuntAnswer | null): Promise<void> => {
      for (const { job, done } of made.runner.asked.splice(0))
        if (job.kind === 'evaluate') done(answer);
      await turn();
    };
    return { ...made, settle };
  };
  const EMPTY_REPLY: HuntAnswer = { kind: 'evaluate', reply: { lairs: [], loops: [] } };

  /*
   * The stat choice rates the character with each stat raised, more asks
   * than ratings are kept. The playing character's is read on every line, so
   * it is the last to go.
   */
  it('keeps the rating read on every line while other characters are rated past what is kept', async () => {
    const { plans, settle } = await ready();
    expect(plans.rated(festus()).kind).toBe('pending');
    await settle(EMPTY_REPLY);
    expect(plans.rated(festus()).kind).toBe('rated');
    const others = DEFAULT_INTERNAL.tuning.hunting.plansKept + 4;
    for (let n = 1; n <= others; n += 1) {
      expect(plans.rated(raised(100 + n)).kind).toBe('pending');
      await settle(EMPTY_REPLY);
      expect(plans.rated(raised(100 + n)).kind).toBe('rated');
      expect(plans.rated(festus()).kind).toBe('rated');
    }
    // Positive control: ratings did go, the first of the others among them.
    expect(plans.rated(raised(101)).kind).toBe('pending');
  });

  it('answers that the rating failed after the ask fails too often, and asks afresh for another character', async () => {
    const { plans, runner, settle } = await ready();
    const most = DEFAULT_INTERNAL.tuning.hunting.ratingFailuresMost;
    for (let n = 1; n <= most; n += 1) {
      // Positive control: each failure before the last is asked again.
      expect(plans.rated(festus())).toEqual({ kind: 'pending' });
      expect(runner.of('evaluate')).toHaveLength(1);
      await settle(null);
    }
    expect(plans.rated(festus())).toEqual({ kind: 'none', why: 'failed' });
    expect(runner.of('evaluate')).toHaveLength(0);
    // Other gear, a level or another shelf is another rating.
    expect(plans.rated(raised(110))).toEqual({ kind: 'pending' });
    expect(runner.of('evaluate')).toHaveLength(1);
    await settle(EMPTY_REPLY);
    expect(plans.rated(raised(110)).kind).toBe('rated');
    expect(plans.rated(festus())).toEqual({ kind: 'none', why: 'failed' });
  });

  it('counts an answer after failures as the end of them', async () => {
    const { plans, settle } = await ready();
    const most = DEFAULT_INTERNAL.tuning.hunting.ratingFailuresMost;
    for (let n = 1; n < most; n += 1) {
      plans.rated(festus());
      await settle(null);
    }
    plans.rated(festus());
    await settle(EMPTY_REPLY);
    expect(plans.rated(festus()).kind).toBe('rated');
  });

  it('does not count an ask let go for newer ones as a failure', async () => {
    const { plans, runner } = await ready();
    const kept = DEFAULT_INTERNAL.tuning.hunting.plansKept;
    const most = DEFAULT_INTERNAL.tuning.hunting.ratingFailuresMost;
    for (let round = 0; round <= most; round += 1) {
      expect(plans.rated(festus())).toEqual({ kind: 'pending' });
      const before = runner.dropped.length;
      // As many newer asks as are kept push the first out, still unanswered.
      for (let n = 1; n <= kept; n += 1) plans.rated(raised(200 + round * kept + n));
      await turn();
      expect(runner.dropped.length).toBeGreaterThan(before);
    }
    expect(plans.rated(festus())).toEqual({ kind: 'pending' });
  });

  it('says an error reading the answer back, with whose rating it was, and counts it', async () => {
    const { plans, said, settle } = await ready();
    const broken = { lairs: null, loops: [] } as unknown as HuntEvaluateReply;
    const data = (await plans.realm()).data;
    let message = '';
    try {
      if (data !== null) hydrate(data, broken);
    } catch (error) {
      message = errorMessage(error);
    }
    expect(message).not.toBe('');
    expect(plans.rated(festus())).toEqual({ kind: 'pending' });
    await settle({ kind: 'evaluate', reply: broken });
    expect(said).toEqual([t('notices.huntPlans.ratingFailed', { name: 'Festus', error: message })]);
    const most = DEFAULT_INTERNAL.tuning.hunting.ratingFailuresMost;
    for (let n = 1; n < most; n += 1) {
      plans.rated(festus());
      await settle({ kind: 'evaluate', reply: broken });
    }
    expect(plans.rated(festus())).toEqual({ kind: 'none', why: 'failed' });
  });
});
