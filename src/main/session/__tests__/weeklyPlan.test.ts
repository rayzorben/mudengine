import { describe, expect, it } from 'vitest';

import { weeklyPlan, type WeeklyPlanParts } from '../weeklyPlan';
import { worldOf } from '../../world/__tests__/realmFile';
import { WorldGraph } from '../../world/WorldGraph';
import type { HuntingAdvice, HuntingSpot } from '../../../shared/hunting';
import {
  weeklyAct,
  type WeeklyBook,
  type WeeklyOffer,
  type WeeklyQuest,
  type WeeklyTask
} from '../../../shared/weeklies';

/** Square 1 - Shop 2 - Temple 3 - Graveyard 4 - Crypt 5, in a row. */
const way = (r: number) => ({ m: 1, r });
const world = worldOf(
  [
    { m: 1, r: 1, n: 'Square', x: { e: way(2) } },
    { m: 1, r: 2, n: 'Shop', x: { w: way(1), e: way(3) }, npc: 1 },
    { m: 1, r: 3, n: 'Temple', x: { w: way(2), e: way(4) }, npc: 2 },
    { m: 1, r: 4, n: 'Graveyard', x: { w: way(3), e: way(5) }, lair: '(Max 2): 3,4,', dl: 3 },
    { m: 1, r: 5, n: 'Crypt', x: { w: way(4) }, npc: 5 }
  ],
  {
    v: 101,
    mobs: [
      { n: 'Skali', hp: 10, i: [1], d: 'h' },
      { n: 'bishop', hp: 10, i: [2], d: 'h' },
      { n: 'zombie', hp: 10, i: [3], d: 'h' },
      { n: 'ghoul', hp: 10, i: [4], d: 'h' },
      { n: 'gravedigger', hp: 10, i: [5], d: 'h' },
      { n: 'ghost', hp: 10, i: [6], d: 'h' }
    ]
  }
);

const task = (text: string, want = 1, have = 0): WeeklyTask => ({
  ...{ text, act: weeklyAct(text), have, want },
  done: have >= want
});

const quest = (tasks: WeeklyTask[], over: Partial<WeeklyQuest> = {}): WeeklyBook => ({
  seen: true,
  offers: [],
  quests: [
    {
      ...{ name: 'The Gravedigger', giver: 'bishop', about: 'graves', tasks, reward: null },
      ...{ ends: 'Jan 03', claimed: false, killed: [], at: 1, ...over }
    }
  ]
});

const spot = (key: string, steps: number, mobs: string[], cycleSeconds = 60): HuntingSpot =>
  ({
    ...{ key, via: 'lair', respawnSeconds: 60, roomCount: 1 },
    mobs: mobs.map((name) => ({ name, experience: 1, perRound: 1 })),
    walk: [{ id: '1/4', map: 1, room: 4, name: key, steps }],
    estimate: { cycleSeconds }
  }) as unknown as HuntingSpot;

function parts(spots: HuntingSpot[] = [], over: Partial<HuntingAdvice> = {}): WeeklyPlanParts {
  const advice = { spots, unmeasured: [], pending: false, refusal: null, ...over };
  return {
    world: () => world,
    here: () => '1/1',
    traveller: () => ({}),
    errands: {
      monsterPlaces: (mobs) => world.killingPlaces(mobs, '1/1', {}, { rooms: 4, radius: 5 }),
      huntingGrounds: () => advice as unknown as HuntingAdvice,
      stepOutOf: () => ({ id: '1/4', name: 'Graveyard', way: 'w' })
    }
  };
}

const plan = (book: WeeklyBook, from = parts()) => weeklyPlan(from, book, 'The Gravedigger');
const steps = (made: ReturnType<typeof weeklyPlan>) =>
  made.steps.map(({ kind, task: text, at }) => [kind, text ?? '', at?.room ?? '']);

describe('the steps of a weekly quest', () => {
  it('asks, then hunts the nearest first, then goes back to the giver', () => {
    const made = plan(
      quest([
        task('Kill gravedigger'),
        task('Kill zombie or ghoul', 40),
        task('Ask Skali about "godfrey"')
      ])
    );
    expect(made.refusal).toBeNull();
    expect(made.left).toEqual([]);
    expect(steps(made)).toEqual([
      ['ask', 'Ask Skali about "godfrey"', '1/2'],
      ['hunt', 'Kill zombie or ghoul', '1/4'],
      ['hunt', 'Kill gravedigger', '1/5'],
      ['claim', '', '1/3']
    ]);
    expect(made.steps[0]!.moves).toBe(1);
    // The resident comes back only as somebody walks in, so the lap steps out and in.
    expect(made.steps[2]!.hunt!.loop.stops.map(({ room }) => room)).toEqual([
      'Crypt 1/5',
      'Graveyard 1/4'
    ]);
    expect(made.steps[1]!.hunt!.fights).toEqual(['zombie', 'ghoul']);
  });

  it('starts one off the board, and refuses one that has not begun', () => {
    const offer: WeeklyOffer = {
      ...{ name: 'The Gravedigger', giver: 'bishop', about: null, reward: null, level: null },
      ...{ starts: null, ends: 'Jan 03', at: 1 }
    };
    const board = (over: Partial<WeeklyOffer>): WeeklyBook => ({
      ...{ seen: true, quests: [] },
      offers: [{ ...offer, ...over }]
    });
    expect(steps(plan(board({})))).toEqual([['start', '', '1/3']]);
    expect(plan(board({})).steps[0]!.about).toBeNull();
    expect(plan(board({ starts: 'Jan 01' })).refusal).toContain('Jan 01');
    expect(plan(board({ giver: null })).refusal).not.toBeNull();
  });

  it('goes to the giver and everyone named first where members come along', () => {
    const ask = 'Ask Skali about "godfrey"';
    const book = quest([task(ask, 1, 1), task('Kill gravedigger')]);
    const along = (...told: string[]) =>
      steps(
        weeklyPlan(parts(), book, 'The Gravedigger', {
          ...{ grounds: new Set<string>(), tasks: new Map<string, string>() },
          told: new Set(told)
        })
      );
    expect(along()).toEqual([['start', '', '1/3']]);
    expect(along('')[0]).toEqual(['ask', ask, '1/2']);
    expect(along('', ask)[0]).toEqual(['hunt', 'Kill gravedigger', '1/5']);
    expect(steps(plan(book))[0]![0]).toBe('hunt');
  });

  it('does what it can and names what it cannot, without going for the reward', () => {
    const made = plan(
      quest([task('Kill ghost'), task('Ask Skali about "godfrey"'), task('10 wolf pelt', 10)])
    );
    expect(steps(made)).toEqual([['ask', 'Ask Skali about "godfrey"', '1/2']]);
    expect(made.left.map(({ task: text }) => text).sort()).toEqual(['10 wolf pelt', 'Kill ghost']);
  });

  it('hunts different monsters where kinds not killed yet are, and passes over a spent ground', () => {
    const grounds = parts([
      spot('sewer', 1, ['filthbug']),
      spot('cave', 5, ['cave worm', 'bat']),
      spot('hills', 50, ['orc', 'goblin'])
    ]);
    const book = quest([task('Kill different monsters', 5, 3)], { killed: ['filthbug'] });
    expect(plan(book, grounds).steps[0]!.hunt!.key).toBe('cave');
    const spent = { grounds: new Set(['cave']), tasks: new Map(), told: null };
    const next = weeklyPlan(grounds, book, 'The Gravedigger', spent);
    expect(next.steps[0]).toMatchObject({ mobs: ['orc', 'goblin'], hunt: { key: 'hills' } });
  });

  it('takes the ground that finishes any forty kills soonest, not the nearest', () => {
    const grounds = parts([spot('slow', 1, ['ogre'], 300), spot('quick', 20, ['rat'], 10)]);
    const made = plan(quest([task('Kill monsters', 40)]), grounds);
    expect(made.steps[0]!.hunt!.key).toBe('quick');
    expect(made.steps[0]!.mobs).toEqual([]);
  });

  it('says it is still working while the survey rates the character', () => {
    const made = plan(quest([task('Kill monsters', 40)]), parts([], { pending: true }));
    expect(made.pending).toBe(true);
    expect(made.steps).toEqual([]);
  });
});

/* The two quests of the launch week on the shipped Paradigm world, from Town Square. */
describe("the launch week's quests", () => {
  const paradigm = WorldGraph.load('resources/world/paradigm.jsonl.gz');
  const from: WeeklyPlanParts = {
    ...parts(),
    world: () => paradigm,
    errands: {
      ...parts().errands,
      monsterPlaces: (mobs) => paradigm.killingPlaces(mobs, '1/1', {}, { rooms: 8, radius: 12 }),
      stepOutOf: () => null
    }
  };

  it('walks the shops of the Silvermere Rounds and ends at the Mayor', () => {
    const shops = ['Skali', 'Lady Sentara', 'Giovanni', 'Colin', 'Thuluk'];
    const asks = shops.map((who) => task(`Ask ${who} about "godfrey"`));
    const made = plan(quest(asks, { giver: 'Mayor Godfrey', about: 'rounds' }), from);
    expect(made.left).toEqual([]);
    expect(made.steps.slice(0, -1).map(({ who }) => who)).toHaveLength(shops.length);
    expect(new Set(made.steps.slice(0, -1).map(({ who }) => who))).toEqual(new Set(shops));
    expect(made.steps.at(-1)).toMatchObject({ kind: 'claim', at: { room: '1/101' } });
    const moves = made.steps.reduce((sum, each) => sum + (each.moves ?? 0), 0);
    expect(moves).toBeLessThanOrEqual(40);
  });

  it("hunts The Gravedigger's risen and their digger in the graveyard", () => {
    const tasks = [
      task('Kill skeleton or zombie or shade or ghoul or wight', 40),
      task('Kill gravedigger')
    ];
    const made = plan(quest(tasks), from);
    expect(made.left).toEqual([]);
    expect(made.steps.map(({ kind }) => kind)).toEqual(['hunt', 'hunt', 'claim']);
    for (const hunt of made.steps.slice(0, 2)) expect(hunt.at!.place).toContain('Graveyard');
  });
});
