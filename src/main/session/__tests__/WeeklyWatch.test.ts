import { beforeEach, describe, expect, it } from 'vitest';

import { WeeklyWatch } from '../WeeklyWatch';
import { Classifier } from '../../parse/Classifier';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import {
  NO_WEEKLIES,
  weeklyNamed,
  weeklyReady,
  type WeekliesSink,
  type WeeklyBook
} from '../../../shared/weeklies';

/* The lines are the wire's own (OCI, yang3 and yin, 2026-12-28), prompts included. */
const NOW = Date.UTC(2026, 11, 28, 2);
const PROMPT = '[HP=37/MA=14]:';
const ROUNDS = [
  'You have started the weekly quest "Silvermere Rounds".',
  '  Ask Skali about "godfrey": not done',
  '  Ask Lady Sentara about "godfrey": not done',
  '  Kill different monsters: 0/5',
  '  Kill monsters: 0/40',
  'Reward: 5 platinum, 2 x minor healing potion. Ends Jan 03.',
  PROMPT
];
const GRAVES = [
  'You have started the weekly quest "The Gravedigger".',
  '  Kill skeleton or zombie or shade or ghoul or wight: 0/40',
  '  Kill gravedigger: 0/1',
  'Reward: A boon from bishop (Utility). Ends Jan 03.',
  PROMPT
];

let clock: number;
let kept: WeeklyBook;
let watch: WeeklyWatch;
let classifier: Classifier;
let seq: number;

const store: WeekliesSink = {
  recallWeeklies: () => kept,
  rememberWeeklies: (book) => void (kept = book)
};

function beside(...names: string[]): CharacterState {
  const occupants = names.map((name) => ({ name, kind: 'mob' }));
  return {
    ...EMPTY_CHARACTER,
    room: { ...EMPTY_CHARACTER.room, occupants }
  } as unknown as CharacterState;
}

function read(...lines: string[]): void {
  for (const text of lines) {
    seq += 1;
    const line = { seq, at: clock, text, plain: text, terminator: 'newline' as const };
    const { block, batch } = classifier.classify(line);
    watch.observe(block, batch, []);
  }
}

/** A monster dies and pays: its death sentence, then the experience line. */
function kill(mob: string): void {
  const line = (text: string) => {
    seq += 1;
    return classifier.classify({ seq, at: clock, text, plain: text, terminator: 'newline' }).block;
  };
  watch.observe(line('The body falls to the ground.'), undefined, [mob]);
  watch.observe(line('You gain 2 experience.'), undefined, []);
}

const rounds = () => weeklyNamed(watch.book, 'Silvermere Rounds')!;
const counts = () => rounds().tasks.map(({ have, want }) => `${have}/${want}`);

beforeEach(() => {
  clock = NOW;
  seq = 0;
  kept = NO_WEEKLIES;
  classifier = new Classifier();
  watch = new WeeklyWatch(
    () => beside('Mayor Godfrey', 'Sheriff Lionheart'),
    {},
    () => clock
  );
  watch.useStore(store);
});

describe('the weekly quests this character has', () => {
  it('reads a started quest with its giver, word, tasks and end', () => {
    watch.noteSent('ask mayor rounds');
    read(...ROUNDS);
    expect(rounds()).toMatchObject({
      giver: 'Mayor Godfrey',
      about: 'rounds',
      ends: 'Jan 03',
      reward: '5 platinum, 2 x minor healing potion'
    });
    expect(rounds().tasks.map(({ act }) => act)).toEqual([
      { kind: 'ask', who: 'Skali', about: 'godfrey' },
      { kind: 'ask', who: 'Lady Sentara', about: 'godfrey' },
      { kind: 'different' },
      { kind: 'any' }
    ]);
    expect(kept).toBe(watch.book);
  });

  it("puts the giver's list with no title on the quest whose tasks it repeats", () => {
    read(...ROUNDS, ...GRAVES);
    read(
      'Mayor Godfrey says "You are not finished yet."',
      '  Ask Skali about "godfrey": done',
      '  Ask Lady Sentara about "godfrey": not done',
      '  Kill different monsters: 3/5',
      '  Kill monsters: 12/40',
      PROMPT
    );
    expect(counts()).toEqual(['1/1', '0/1', '3/5', '12/40']);
    expect(weeklyNamed(watch.book, 'The Gravedigger')!.tasks[0]!.have).toBe(0);
  });

  it('counts each paid kill once, a kind once, and leaves the last to the server', () => {
    read(...ROUNDS, ...GRAVES);
    kill('filthbug');
    kill('filthbug');
    kill('zombie');
    expect(counts()).toEqual(['0/1', '0/1', '2/5', '3/40']);
    expect(weeklyNamed(watch.book, 'The Gravedigger')!.tasks[0]!.have).toBe(1);
    for (let nth = 0; nth < 60; nth += 1) kill('filthbug');
    expect(rounds().tasks[3]).toMatchObject({ have: 39, done: false });
  });

  it('finishes a task on the done line, the quest on the folded last one, and the reward', () => {
    watch.noteSent('ask mayor rounds');
    read(...ROUNDS);
    read('Weekly quest "Silvermere Rounds": Ask Skali about "godfrey" - done.', PROMPT);
    expect(counts()).toEqual(['1/1', '0/1', '0/5', '0/40']);
    expect(weeklyReady(rounds())).toBe(false);
    read(
      'Weekly quest "Silvermere Rounds": all requirements met. Return to Mayor',
      'Godfrey.',
      PROMPT
    );
    expect(weeklyReady(rounds())).toBe(true);
    read('You have completed the weekly quest "Silvermere Rounds".', 'You receive 5 platinum.');
    expect(rounds().claimed).toBe(true);
  });

  it('keeps the book through a reconnect and drops a quest after its day', () => {
    read(...ROUNDS);
    watch.reset();
    expect(rounds().tasks).toHaveLength(4);
    clock = Date.UTC(2027, 0, 3, 22);
    watch.reset();
    expect(watch.book.quests).toHaveLength(1);
    clock = Date.UTC(2027, 0, 5, 2);
    watch.reset();
    expect(watch.book.quests).toHaveLength(0);
  });

  it('takes the word a greeting states onto the board quest of that giver', () => {
    read(
      "+---------------------------- Adventurer's Board -----------------------------+",
      '| CURRENT                                                                     |',
      '|   The Gravedigger (bishop)                                      Ends Jan 03 |',
      '|     Reward (Utility): +10 Quickness, +5 Encum%                              |',
      '| UPCOMING                                                                    |',
      '|   Bull by the Horns (Helfgrim)                                Starts Jan 01 |',
      '+-----------------------------------------------------------------------------+',
      'bishop may have a task for you (graves)'
    );
    expect(watch.book.offers).toMatchObject([
      { name: 'The Gravedigger', about: 'graves', reward: 'Utility: +10 Quickness, +5 Encum%' },
      { name: 'Bull by the Horns', about: null, starts: 'Jan 01' }
    ]);
    // The reward's own line says less than the board, so the board's stays.
    read(...GRAVES);
    expect(weeklyNamed(watch.book, 'The Gravedigger')).toMatchObject({
      giver: 'bishop',
      about: 'graves',
      reward: 'Utility: +10 Quickness, +5 Encum%'
    });
  });

  it("gives a giver's second word to the quest whose word is unread", () => {
    watch.noteSent('ask bishop graves');
    read(...GRAVES);
    watch = new WeeklyWatch(
      () => beside('bishop'),
      {},
      () => clock
    );
    kept = {
      ...kept,
      quests: kept.quests.map((quest) => ({ ...quest, giver: 'bishop' })),
      offers: ['Relics', 'Candles'].map((name) => ({
        ...{ name, giver: 'bishop', about: null, reward: null, level: null },
        ...{ starts: null, ends: 'Jan 03', at: clock }
      }))
    };
    watch.useStore(store);
    // Two words for two quests: neither is guessed.
    read('bishop may have a task for you (graves, relic, candle)');
    expect(watch.book.offers.map(({ about }) => about)).toEqual([null, null]);
    kept = { ...kept, offers: kept.offers.slice(0, 1) };
    watch.useStore(store);
    read('bishop may have a task for you (graves, relic)');
    expect(watch.book.offers[0]!.about).toBe('relic');
  });

  it('forgets what is running when the server says nothing is', () => {
    read(...ROUNDS, 'You have no weekly quests in progress.');
    expect(watch.book.quests).toHaveLength(0);
  });
});
