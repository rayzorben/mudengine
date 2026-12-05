import { describe, expect, it } from 'vitest';

import {
  activityOf,
  filterOf,
  foldStatlines,
  fraction,
  inFilter,
  keyboardUp,
  phoneWanted,
  runsOf,
  statPairs
} from '../phone';

describe('phoneWanted', () => {
  it('follows the media query without a flag', () => {
    expect(phoneWanted('', true)).toBe(true);
    expect(phoneWanted('', false)).toBe(false);
  });

  it('lets ?phone force it either way', () => {
    expect(phoneWanted('?phone=1', false)).toBe(true);
    expect(phoneWanted('?phone=0', true)).toBe(false);
  });
});

describe('fraction', () => {
  it('is unknown, never 0, while either figure is unknown or the maximum is 0', () => {
    expect(fraction(null, 100)).toBeNull();
    expect(fraction(50, null)).toBeNull();
    expect(fraction(0, 0)).toBeNull();
  });

  it('is the share left, kept between 0 and 1', () => {
    expect(fraction(50, 200)).toBe(0.25);
    expect(fraction(0, 200)).toBe(0);
    expect(fraction(300, 200)).toBe(1);
  });
});

describe('runsOf', () => {
  it('cuts a line at each colour change and keeps the words', () => {
    expect(runsOf('a \x1b[31mred\x1b[0m b')).toEqual([
      { text: 'a ', tone: null, bold: false },
      { text: 'red', tone: 'red', bold: false },
      { text: ' b', tone: null, bold: false }
    ]);
  });

  it('reads bright colours and bold as bold, and a reset as plain', () => {
    expect(runsOf('\x1b[1;33mgold\x1b[0mx')).toEqual([
      { text: 'gold', tone: 'yellow', bold: true },
      { text: 'x', tone: null, bold: false }
    ]);
    expect(runsOf('\x1b[92mhi')).toEqual([{ text: 'hi', tone: 'green', bold: true }]);
  });

  it('drops cursor sequences and gives nothing for an empty line', () => {
    expect(runsOf('\x1b[79D\x1b[Kready')).toEqual([{ text: 'ready', tone: null, bold: false }]);
    expect(runsOf('')).toEqual([]);
  });
});

describe('foldStatlines', () => {
  const line = (plain: string) => ({ plain });
  const isStatline = (plain: string) => plain.startsWith('[HP=');

  it('folds a run of statlines and the blank lines inside it into one mark', () => {
    const lines = [
      line('se'),
      line('[HP=9/216]:'),
      line(''),
      line('[HP=9/216]:'),
      line('small wraith casts agony on you for 26 damage!')
    ];
    expect(foldStatlines(lines, isStatline)).toEqual([
      { kind: 'line', line: lines[0] },
      { kind: 'fold', first: lines[1], count: 2 },
      { kind: 'line', line: lines[4] }
    ]);
  });

  it('keeps a blank line that is not inside a run', () => {
    const lines = [line('a'), line(''), line('b')];
    expect(foldStatlines(lines, isStatline).map((one) => one.kind)).toEqual([
      'line',
      'line',
      'line'
    ]);
  });
});

describe('statPairs', () => {
  it("reads a party member's @stats reply as key and figure, in the order it was sent", () => {
    expect(statPairs('{STR=160,INT=80,WIL=80,AGI=122,HEA=81,CHA=50,LVL=59,TRA=0}')).toEqual([
      ['STR', 160],
      ['INT', 80],
      ['WIL', 80],
      ['AGI', 122],
      ['HEA', 81],
      ['CHA', 50],
      ['LVL', 59],
      ['TRA', 0]
    ]);
  });

  it('is null for any other reply or line', () => {
    expect(statPairs('{HP=810/872,MA=171/189}')).toBeNull();
    expect(statPairs('{mudengine 0.14.1}')).toBeNull();
    expect(statPairs('@stats')).toBeNull();
  });
});

describe('activityOf', () => {
  it('says the first that holds: a fight over a rest over a walk over a loop', () => {
    const none = { engaged: false, resting: false, walking: false, looping: false };
    expect(activityOf(none)).toBe('idle');
    expect(activityOf({ ...none, looping: true, walking: true })).toBe('walking');
    expect(activityOf({ ...none, looping: true, resting: true })).toBe('resting');
    expect(activityOf({ ...none, resting: true, engaged: true })).toBe('fighting');
  });
});

describe('chat filters', () => {
  it('shows a telepath under Telepath and All, and nowhere else', () => {
    expect(inFilter('conversation-telepath', 'all')).toBe(true);
    expect(inFilter('conversation-telepath', 'telepath')).toBe(true);
    expect(inFilter('conversation-telepath', 'gossip')).toBe(false);
  });

  it('names the filter each channel shows under', () => {
    expect(filterOf('conversation-gangpath')).toBe('gang');
    expect(filterOf('conversation-local')).toBe('room');
  });
});

describe('keyboardUp', () => {
  it('needs a focused field and a clearly shorter window', () => {
    expect(keyboardUp(600, 900, true)).toBe(true);
    expect(keyboardUp(600, 900, false)).toBe(false);
  });

  it('does not take the browser bars for a keyboard', () => {
    expect(keyboardUp(860, 900, true)).toBe(false);
    expect(keyboardUp(900, 900, true)).toBe(false);
  });
});
