import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import {
  WeeklyRunner,
  type PlannedWeekly,
  type PlannedWeeklyStep,
  type WeeklyRunPlanner
} from '../WeeklyRunner';
import { tuning } from '../../app/tuning';
import type { SafetyDecision } from '../../../shared/automation';
import type { Block } from '../../../shared/blocks';
import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import type { QuestRunProgress } from '../../../shared/quests';
import {
  weeklyAct,
  weeklyClaimed,
  weeklyKill,
  weeklyListed,
  weeklyStarted,
  weeklyTaskDone,
  type WeeklyBook,
  type WeeklyQuest
} from '../../../shared/weeklies';
import type { Route } from '../../../shared/world';

const NAME = 'The Gravedigger';
const ROUTE = { steps: [{}], cost: 1, blocked: false } as unknown as Route;
const ASK = 'Ask Skali about "godfrey"';
const KILL = 'Kill gravedigger';

let clock: number;
let sent: string[];
let notices: string[];
let decisions: SafetyDecision[];
let published: QuestRunProgress[];
let told: string[];
let queue: CommandQueue;
let book: WeeklyBook;
let here: string;
let walking: boolean;
let looping: boolean;
let partyWaits: boolean;
let stops: string[];
let laps: number;
let combat: boolean;
let fighting: Set<string>;
let loops: string[];
let steps: PlannedWeeklyStep[];
let left: PlannedWeekly['left'];
let runner: WeeklyRunner;

const step = (over: Partial<PlannedWeeklyStep>): PlannedWeeklyStep => ({
  ...{ kind: 'ask', who: null, about: null, mobs: [], task: null, moves: 1 },
  at: { room: '1/2', place: 'Shop' },
  ...over
});
const START = step({ kind: 'start', who: 'bishop' });
const CLAIM = step({ kind: 'claim', who: 'bishop', about: 'graves' });
const SKALI = step({ who: 'Skali', about: 'godfrey', task: ASK });
const HUNT = step({
  ...{ kind: 'hunt', mobs: ['gravedigger'], task: KILL },
  hunt: { loop: { name: 'graves', stops: [] }, key: KILL, fights: ['gravedigger'] }
});

const inRoom = (...who: string[]): CharacterState =>
  ({
    ...EMPTY_CHARACTER,
    name: 'Yang',
    party: {
      ...EMPTY_CHARACTER.party,
      members: ['Yang', 'Yin', 'Bob'].map((name) => partyMember(name, { health: 1 }))
    },
    phase: 'in-game',
    room: { ...EMPTY_CHARACTER.room, occupants: who.map((name) => ({ name, kind: 'mob' })) }
  }) as unknown as CharacterState;

const listing = (...texts: string[]) =>
  weeklyListed(
    weeklyStarted(book, NAME, { giver: 'bishop', about: 'graves' }, clock),
    NAME,
    texts.map((text) => ({ text, act: weeklyAct(text), have: 0, want: 1, done: false })),
    clock
  );

const planner: WeeklyRunPlanner = {
  here: () => here,
  routeTo: () => ROUTE,
  walk: () => {
    walking = true;
    return null;
  },
  stopWalking: () => void (walking = false),
  moveInFlight: () => false,
  walking: () => walking,
  busy: () => false,
  looping: () => looping,
  partyHolds: () => partyWaits,
  laps: () => laps,
  runLoop: (loop) => {
    loops.push(loop.name);
    looping = true;
    return null;
  },
  stopLoop: (reason) => {
    stops.push(reason);
    looping = false;
    partyWaits = false;
  },
  fightFor: (mob) => void fighting.add(mob),
  stopFighting: (mob) => void fighting.delete(mob),
  switches: { on: () => combat, set: (_name, on) => void (combat = on) },
  book: () => book,
  plan: (_name, spent) => ({
    steps: steps.filter((each) => each.task === null || !spent.tasks.has(each.task)),
    left: [...left, ...[...spent.tasks].map(([task, why]) => ({ task, why }))],
    refusal: null,
    pending: false
  }),
  remotes: () => ({
    ask: (who, name, _state, argument) => {
      told.push(`/${who} @${name} ${argument ?? ''}`);
      return true;
    }
  })
};

/** The quest wanting two of its boss, so one kill moves the count. */
const twoWanted = (quest: WeeklyQuest): WeeklyQuest => ({
  ...quest,
  tasks: quest.tasks.map((task) => (task.text === KILL ? { ...task, want: 3 } : task))
});

/** The walk arrives at the step's room, with `who` in it. */
function arrive(...who: string[]): void {
  here = '1/2';
  walking = false;
  runner.onWalkEnded(true, null, inRoom(...who));
}

beforeEach(() => {
  vi.useFakeTimers();
  clock = Date.now();
  [sent, notices, decisions, published, told, loops, left] = [[], [], [], [], [], [], []];
  steps = [];
  stops = [];
  partyWaits = false;
  book = { seen: true, quests: [], offers: [] };
  here = '1/1';
  [walking, looping, laps, combat] = [false, false, 0, true];
  fighting = new Set();
  queue = new CommandQueue(DEFAULT_CONFIG.automation, { send: (command) => sent.push(command) });
  runner = new WeeklyRunner(
    { ...DEFAULT_CONFIG.automation.quests, enabled: true },
    true,
    queue,
    planner,
    {
      notice: (message) => notices.push(message),
      decided: (decision) => decisions.push(decision),
      progress: (progress) => published.push(progress)
    },
    () => clock
  );
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

describe('carrying out a weekly quest', () => {
  it('greets the giver for the word, asks it, and does what it lists', () => {
    steps = [START];
    expect(runner.start(NAME, inRoom(), [])).toBeNull();
    expect(walking).toBe(true);
    arrive('bishop');
    expect(sent).toEqual(['greet bishop']);
    book = {
      ...book,
      offers: [
        {
          ...{ name: NAME, giver: 'bishop', about: 'graves', reward: null, level: null },
          ...{ starts: null, ends: 'Jan 03', at: clock }
        }
      ]
    };
    queue.notePrompt();
    runner.onCharacter(inRoom('bishop'));
    vi.advanceTimersByTime(5000);
    expect(sent.at(-1)).toBe('ask bishop graves');
    book = listing(KILL);
    steps = [HUNT, CLAIM];
    runner.onCharacter(inRoom('bishop'));
    runner.onCharacter(inRoom('bishop'));
    expect(loops).toEqual(['graves']);
    expect(runner.progress).toMatchObject({ status: 'running', name: NAME, block: null });
    expect(runner.progress.steps.map(({ state }) => state)).toEqual(['done', 'now', 'left']);
  });

  it('hunts until the server says the task is done, then gives back what it borrowed', () => {
    combat = false;
    book = listing(KILL);
    steps = [HUNT, CLAIM];
    runner.start(NAME, inRoom(), []);
    expect(combat).toBe(true);
    expect([...fighting]).toEqual(['gravedigger']);
    // A kill this client counted is not the server's word.
    book = weeklyKill(book, 'gravedigger');
    runner.onCharacter(inRoom());
    expect(looping).toBe(true);
    book = weeklyTaskDone(book, NAME, KILL, clock);
    steps = [CLAIM];
    runner.onCharacter(inRoom());
    expect(looping).toBe(false);
    expect(combat).toBe(false);
    expect(fighting.size).toBe(0);
    arrive('bishop');
    expect(sent).toEqual(['ask bishop graves']);
    book = weeklyClaimed(book, NAME, clock);
    runner.onCharacter(inRoom('bishop'));
    runner.onCharacter(inRoom('bishop'));
    expect(runner.running).toBe(false);
    expect(published.at(-1)?.status).toBe('done');
  });

  it('passes each ask on to the members once, and waits for them before going on', () => {
    book = listing(ASK);
    steps = [SKALI, CLAIM];
    runner.start(NAME, inRoom(), ['Yin']);
    arrive('Skali');
    expect(sent).toEqual(['ask Skali godfrey']);
    expect(told).toEqual(['/Yin @do ask Skali godfrey']);
    book = weeklyTaskDone(book, NAME, ASK, clock);
    steps = [CLAIM];
    here = '1/1';
    runner.onCharacter(inRoom('Skali'));
    runner.onCharacter(inRoom('Skali'));
    expect(walking).toBe(false);
    clock += tuning().quests.replyMs;
    runner.onCharacter(inRoom('Skali'));
    expect(walking).toBe(true);
  });

  it('keeps auto-combat on until the last fight of a hunt is over', () => {
    combat = false;
    book = listing(KILL);
    steps = [HUNT, CLAIM];
    runner.start(NAME, inRoom(), []);
    book = weeklyTaskDone(book, NAME, KILL, clock);
    steps = [CLAIM];
    const still = inRoom('ghoul');
    runner.onCharacter({ ...still, inCombat: true });
    expect(looping).toBe(false);
    expect(combat).toBe(true);
    runner.onCharacter(inRoom());
    expect(combat).toBe(false);
  });

  it('stops a hunt held for the party, or not started yet for it, for good', () => {
    book = listing(KILL);
    steps = [HUNT];
    runner.start(NAME, inRoom(), ['Yin']);
    // A member's `@wait`: the lap is stopped and walks on by itself.
    looping = false;
    partyWaits = true;
    runner.onCharacter(inRoom());
    expect(runner.running).toBe(true);
    runner.stop('you asked it to');
    expect(partyWaits).toBe(false);
    expect(stops).toHaveLength(1);
    // Held at its start while the members are asked: never seen running.
    runner.start(NAME, inRoom(), ['Yin']);
    looping = false;
    runner.stop('you asked it to');
    expect(stops).toHaveLength(2);
  });

  it("stops the player's own lap held for the party when a run starts", () => {
    partyWaits = true;
    book = listing(ASK);
    steps = [SKALI];
    runner.start(NAME, inRoom(), []);
    expect(partyWaits).toBe(false);
  });

  it('gives a hunt up after an hour with nothing counted, and goes on with the rest', () => {
    book = listing(KILL, ASK);
    steps = [HUNT, SKALI];
    runner.start(NAME, inRoom(), []);
    clock += tuning().quests.huntIdleMs / 2;
    book = weeklyKill({ ...book, quests: book.quests.map(twoWanted) }, 'gravedigger');
    runner.onCharacter(inRoom());
    clock += tuning().quests.huntIdleMs * 0.75;
    runner.onCharacter(inRoom());
    // The count moved within the hour.
    expect(looping).toBe(true);
    clock += tuning().quests.huntIdleMs;
    runner.onCharacter(inRoom());
    expect(looping).toBe(false);
    expect(walking).toBe(true);
  });

  it('asks again for the members what this character has already done', () => {
    book = weeklyTaskDone(listing(ASK), NAME, ASK, clock);
    steps = [SKALI, CLAIM];
    here = '1/2';
    runner.start(NAME, inRoom('Skali'), ['Yin']);
    runner.onCharacter(inRoom('Skali'));
    expect(sent).toEqual(['ask Skali godfrey']);
    expect(told).toEqual(['/Yin @do ask Skali godfrey']);
    runner.onCharacter(inRoom('Skali'));
    expect(runner.progress.steps[0]!.state).toBe('done');
  });

  it('puts aside a boss killed too recently, does the rest and ends naming it', () => {
    book = listing(KILL, ASK);
    steps = [HUNT, SKALI];
    runner.start(NAME, inRoom(), []);
    runner.observe({
      type: 'attack-forbidden',
      groups: { target: 'nasty gravedigger', left: '42m' }
    } as unknown as Block);
    expect(looping).toBe(false);
    runner.onCharacter(inRoom());
    expect(walking).toBe(true);
    arrive('Skali');
    book = weeklyTaskDone(book, NAME, ASK, clock);
    steps = [HUNT];
    runner.onCharacter(inRoom('Skali'));
    runner.onCharacter(inRoom('Skali'));
    expect(runner.running).toBe(false);
    expect(runner.progress.reason).toContain('42m');
  });

  it("ends on the player's own Stop, steering and auto-combat off", () => {
    book = listing(KILL);
    steps = [HUNT];
    runner.start(NAME, inRoom(), []);
    combat = false;
    runner.onCharacter(inRoom());
    expect(runner.running).toBe(false);
    combat = true;
    looping = false;
    runner.start(NAME, inRoom(), []);
    runner.notePlayerMoved();
    expect(runner.running).toBe(false);
    expect(looping).toBe(false);
  });

  it('refuses on the record, and starts nothing it can do no part of', () => {
    left = [{ task: '10 wolf pelt', why: 'unknown' }];
    expect(runner.start(NAME, inRoom(), [])).toContain('10 wolf pelt');
    expect(decisions.at(-1)).toMatchObject({ acted: false });
    runner.configure({ ...DEFAULT_CONFIG.automation.quests, enabled: false }, true);
    steps = [SKALI];
    expect(runner.start(NAME, inRoom(), [])).not.toBeNull();
    expect(runner.running).toBe(false);
  });
});
