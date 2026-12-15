import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  FOLD_VERSION,
  foldFight,
  mergeFolds,
  summarizeFolds,
  summarizeFoldsOf,
  type FightFolds,
  type FightRecord
} from '../fights';

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'fights.ts'), 'utf8');

/** One top-level declaration's text, comments and spacing taken out. */
const declaration = (opening: string): string => {
  const start = SOURCE.indexOf(opening);
  expect(start, opening).toBeGreaterThanOrEqual(0);
  const end = SOURCE.indexOf('\n}\n', start);
  return SOURCE.slice(start, end + 2)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
    .replace(/\s+/g, ' ');
};

/**
 * What each `FOLD_VERSION` folded with. A saved fold is trusted by its
 * version alone, so a change to the fold code that kept the number would
 * have every segment answer from totals the new code would not make.
 */
const FOLDED_WITH: Readonly<Record<number, string>> = {
  1: '7937e008f3996b5f',
  2: '7a106db7bc88f217',
  3: '25d2950aa42f1c27',
  4: 'f84fcf94783305cc',
  5: '4068266818964903'
};

describe('the fold version', () => {
  it('moves whenever the fold code does', () => {
    const code = ['export interface FightFold {', 'export function foldFight(']
      .map(declaration)
      .join('\n');
    const digest = crypto.createHash('sha256').update(code).digest('hex').slice(0, 16);
    expect(
      FOLDED_WITH[FOLD_VERSION],
      `the fold code changed: raise FOLD_VERSION and add ${digest} for it`
    ).toBe(digest);
  });
});

describe('a monster that followed', () => {
  it('is counted in its summary, and a fight it did not follow is not', () => {
    const fight = (followed: boolean): FightRecord =>
      ({
        at: 1,
        ms: null,
        mob: 'orc',
        killed: true,
        mine: 10,
        others: 0,
        blows: 2,
        wound: null,
        opened: true,
        ...(followed ? { followed: true } : {})
      }) as FightRecord;
    const folds: FightFolds = new Map();
    foldFight(folds, fight(true));
    foldFight(folds, fight(false));
    expect(summarizeFolds([folds], 'orc')).toMatchObject({ fights: 2, followed: 1 });
  });
});

describe('the latest kill', () => {
  const fight = (at: number, killed: boolean): FightRecord =>
    ({
      at,
      ms: null,
      mob: 'orc',
      killed,
      mine: 10,
      others: 0,
      blows: 2,
      wound: null
    }) as FightRecord;

  it('is the last blow of the newest fight that killed it', () => {
    const folds: FightFolds = new Map();
    for (const each of [fight(100, true), fight(300, true), fight(500, false)]) {
      foldFight(folds, each);
    }
    expect(summarizeFolds([folds], 'orc')).toMatchObject({ latest: 500, latestKill: 300 });
  });

  it('is null for a monster never killed', () => {
    const folds: FightFolds = new Map();
    foldFight(folds, fight(100, false));
    expect(summarizeFolds([folds], 'orc')?.latestKill).toBeNull();
  });
});

describe('merging folds', () => {
  const fight = (over: Partial<FightRecord>): FightRecord =>
    ({
      at: 1,
      ms: 1000,
      mob: 'rat',
      killed: true,
      mine: 10,
      others: 0,
      blows: 2,
      opened: true,
      level: 3,
      ...over
    }) as FightRecord;

  it('adds up to what one fold of every fight says', () => {
    const fights = [
      fight({ at: 5 }),
      fight({ mob: 'orc', ms: null, killed: false }),
      fight({ at: 9, mine: 30, level: 4 }),
      fight({ mob: 'orc', opened: false, at: 2 })
    ];
    const whole: FightFolds = new Map();
    for (const each of fights) foldFight(whole, each);
    const merged: FightFolds = new Map();
    for (const half of [fights.slice(0, 2), fights.slice(2)]) {
      const folds: FightFolds = new Map();
      for (const each of half) foldFight(folds, each);
      mergeFolds(merged, folds);
    }
    expect(merged).toEqual(whole);
    expect(summarizeFolds([merged], 'rat')).toEqual(summarizeFolds([whole], 'rat'));
  });
});

describe('asking about many monsters at once', () => {
  const fight = (mob: string, at: number): FightRecord =>
    ({
      at,
      ms: 1000,
      mob,
      killed: true,
      mine: 10,
      others: 0,
      blows: 2,
      wound: null,
      opened: true
    }) as FightRecord;
  const realm: Readonly<Record<string, string>> = {
    'small giant rat': 'giant rat',
    'large giant rat': 'giant rat'
  };

  it('resolves each printed name once and answers as one name at a time does', () => {
    const before: FightFolds = new Map();
    const now: FightFolds = new Map();
    foldFight(before, fight('small giant rat', 1));
    foldFight(before, fight('giant rat king', 2));
    foldFight(now, fight('large giant rat', 3));
    foldFight(now, fight('orc', 4));
    const asked: string[] = [];
    const resolve = (printed: string): string => {
      asked.push(printed);
      return realm[printed] ?? printed;
    };
    const names = ['giant rat', 'giant rat king', 'orc', 'cave bear', 'kobold', 'dragon'];
    const all = summarizeFoldsOf([before, now], names, resolve);
    // Four printed names in the record and six asked make ten calls.
    expect(asked).toHaveLength(4 + names.length);
    expect([...all.keys()]).toEqual(['giant rat', 'giant rat king', 'orc']);
    expect(all.get('giant rat')).toMatchObject({ fights: 2, latestKill: 3 });
    for (const name of names) {
      expect(all.get(name) ?? null).toEqual(summarizeFolds([before, now], name, resolve));
    }
  });
});
