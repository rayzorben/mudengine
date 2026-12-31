import { describe, expect, it } from 'vitest';

import { partialPattern } from '../partialPattern';

describe('partialPattern', () => {
  it.each([
    [
      '^>> .+ has just logged (on|off), \\d+ users? on-line',
      '>> Grom has just logged off, 35 users on-line'
    ],
    ['^\\S* \\(.*\\) just (?:connected to|left) \\x57orld!$', 'a.net (A (b)) just left World!'],
    ['^[^\\]a-c]{2,3}?[\\w]+\\b x{,2}$', '--word x{,2}'],
    ['^(?<who>\\w+) hits (?!you)(?=o)\\w+, \\k<who> (\\w)\\2$', 'Yang hits orc, Yang oo'],
    ['(?<=a)b|^(cd)+( \\(.*\\))?$', 'cdcd (x)'],
    ['^\\c1b', '\\c1b']
  ])('%s takes every start of a line it matches', (pattern, line) => {
    // Positive control: the pattern does match the whole line.
    expect(new RegExp(pattern).test(line)).toBe(true);
    const starts = partialPattern(pattern);
    for (let end = 0; end <= line.length; end += 1) {
      expect(starts?.test(line.slice(0, end)), line.slice(0, end)).toBe(true);
    }
  });

  it('refuses a line that has already gone another way', () => {
    const starts = partialPattern('^>> \\w+ has just logged (on|off)$');
    // Positive control: a line still on its way is taken.
    expect(starts?.test('>> Grom has just')).toBe(true);
    for (const line of ['> ', 'You swing', '>> Grom has just logged up']) {
      expect(starts?.test(line), line).toBe(false);
    }
  });

  it.each(['(\\w+\\s?)+has just logged', '^(a|ab)*c'])('does not rewrite %s', (pattern) => {
    expect(partialPattern(pattern)).toBeNull();
  });
});
