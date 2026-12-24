import { describe, expect, it } from 'vitest';

import { INSIDE, nameScore, nameWords, readNameQuery, weakestWord, WHOLE_NAME } from '../nameMatch';

const score = (typed: string, name: string): number => {
  const query = readNameQuery(typed);
  return query === null ? 0 : nameScore(query, nameWords(name));
};

describe('how well a typed line matches a name', () => {
  it('reads a line and a name as lower-cased words', () => {
    expect(nameWords("  The Smith's  Forge, north-east ")).toEqual([
      'the',
      'smiths',
      'forge',
      'north',
      'east'
    ]);
    expect(readNameQuery(' - ')).toBeNull();
  });

  it('scores the name typed in full as the most there is', () => {
    expect(score('bank of godfrey', 'Bank of Godfrey')).toBe(WHOLE_NAME);
    expect(score('BANK', 'Bank')).toBe(WHOLE_NAME);
  });

  it('finds a name through a typo, a missing letter, an abbreviation and words out of order', () => {
    for (const typed of ['bnk godfry', 'godfrey bank', 'bank godfery', 'bank of godfre', 'gdfry']) {
      expect(score(typed, 'Bank of Godfrey'), typed).toBeGreaterThan(0.35);
    }
  });

  it('scores nothing where a typed word is in no word of the name', () => {
    expect(score('bank tavern', 'Bank of Godfrey')).toBe(0);
    // Three letters are too few to read as mistyped.
    expect(score('bxk', 'Bank')).toBe(0);
    expect(score('godfrey', 'Darkwood Forest')).toBe(0);
  });

  it('scores a whole word above its start, a start above the inside, and each above a loose match', () => {
    const whole = score('bank', 'River Bank');
    const start = score('ban', 'River Bank');
    const inside = score('ank', 'River Bank');
    const typo = score('bamk', 'River Bank');
    const shortened = score('bnk', 'River Bank');
    expect(whole).toBeGreaterThan(start);
    expect(start).toBeGreaterThan(inside);
    expect(inside).toBeGreaterThan(typo);
    expect(typo).toBeGreaterThan(shortened);
    expect(shortened).toBeGreaterThan(0);
  });

  it('scores one typed word found whole above any start, and a start above anything looser', () => {
    // The lowest a whole word scores against the highest a start does, and so on down.
    expect(score('ban', 'The Long Hall of the Ban')).toBeGreaterThan(score('ban', 'Bank'));
    expect(score('ban', 'The Long Hall of the Bank')).toBeGreaterThan(score('ank', 'Bank'));
  });

  it('scores the shorter name, the name the line starts and the typed order higher', () => {
    expect(score('bank', 'Bank')).toBeGreaterThan(score('bank', 'Bank of Godfrey'));
    expect(score('bank', 'Bank of Godfrey')).toBeGreaterThan(score('bank', 'River Bank'));
    expect(score('bank godfrey', 'Bank of Godfrey')).toBeGreaterThan(
      score('godfrey bank', 'Bank of Godfrey')
    );
  });

  it('allows a second typo only in a long word, and scores it lower', () => {
    expect(score('silvermre', 'Silvermere')).toBeGreaterThan(score('silvrmre', 'Silvermere'));
    expect(score('silvrmre', 'Silvermere')).toBeGreaterThan(0);
    expect(score('gdofery', 'Godfrey')).toBe(0);
  });

  it('reads two letters swapped as one typo', () => {
    expect(score('gofdrey', 'Godfrey')).toBe(score('godfrex', 'Godfrey'));
  });

  it('fits a line as well as its worst word', () => {
    const fit = (typed: string): number =>
      weakestWord(readNameQuery(typed)!, nameWords('Save a bug report'));
    expect(fit('report bug')).toBe(1);
    expect(fit('bug rep')).toBeLessThan(1);
    expect(fit('bug port')).toBe(INSIDE);
    expect(fit('bug reprot')).toBeLessThan(INSIDE);
    expect(fit('bug tavern')).toBe(0);
  });
});
