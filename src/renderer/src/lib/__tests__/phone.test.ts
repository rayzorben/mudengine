import { describe, expect, it } from 'vitest';

import { AUTOMATION_SWITCH_NAMES } from '@shared/automationSwitches';
import type { LineTerminator } from '@shared/types';
import {
  activityOf,
  filterOf,
  foldStatlines,
  fraction,
  groupOf,
  inFilter,
  keyboardUp,
  phoneLink,
  phoneWanted,
  runsOf,
  statPairs,
  SWITCH_GROUPS,
  warnsOff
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

describe('phoneLink', () => {
  it('has nothing to say while connected, a redial just finished included', () => {
    expect(phoneLink('connected', false)).toBeNull();
    expect(phoneLink('connected', true)).toBeNull();
  });

  it('tells the wait between redials from nobody dialling', () => {
    expect(phoneLink('closed', true)).toBe('retrying');
    expect(phoneLink('connecting', true)).toBe('retrying');
    expect(phoneLink('closed', false)).toBe('down');
    expect(phoneLink('error', false)).toBe('down');
    expect(phoneLink('idle', false)).toBe('down');
  });

  it('says a first dial and a close under way', () => {
    expect(phoneLink('connecting', false)).toBe('connecting');
    expect(phoneLink('closing', true)).toBe('closing');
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

  // Yang's mudcap on MajorMUD, 2026-12-24.
  it('hides the random letter MajorMUD writes over in each exit word', () => {
    expect(runsOf('\x1b[0;32mObvious exits: nU\borth, sN\bouth')).toEqual([
      { text: 'Obvious exits: north, south', tone: 'green', bold: false }
    ]);
  });

  it('gives a letter written over the colour of the one that replaced it', () => {
    expect(runsOf('\x1b[32msN\x1b[1;31m\bouth')).toEqual([
      { text: 's', tone: 'green', bold: false },
      { text: 'outh', tone: 'red', bold: true }
    ]);
  });
});

describe('foldStatlines', () => {
  const line = (plain: string, terminator: LineTerminator = 'newline') => ({ plain, terminator });
  const isStatline = (plain: string) => plain.startsWith('[HP=');

  it('folds a run of statlines and the blank lines inside it into its last statline', () => {
    const lines = [
      line('se'),
      line('[HP=9/216]:', 'repaint'),
      line(''),
      line('[HP=8/216]:', 'repaint'),
      line('small wraith casts agony on you for 26 damage!')
    ];
    expect(foldStatlines(lines, isStatline)).toEqual([
      { kind: 'line', line: lines[0] },
      { kind: 'fold', first: lines[1], last: lines[3], count: 2, after: null },
      { kind: 'line', line: lines[4] }
    ]);
  });

  // Cretin's mudcap, 2026-12-06 UTC, t=4017..4041: the waiting prompt is framed by
  // the idle flush, the echo follows on its own line, and each erase is a
  // repaint line with nothing in it.
  it('writes the echo after a waiting prompt on its row and drops the erase markers', () => {
    const lines = [
      line('[HP=176/176,MA=138/154]:', 'flush'),
      line('blur'),
      line('', 'repaint'),
      line('You cast blur on Cretin!'),
      line('', 'repaint'),
      line('[HP=176/176,MA=134/154]:', 'repaint'),
      line('You are blurred!')
    ];
    expect(foldStatlines(lines, isStatline)).toEqual([
      { kind: 'fold', first: lines[0], last: lines[0], count: 1, after: lines[1] },
      { kind: 'line', line: lines[3] },
      { kind: 'fold', first: lines[5], last: lines[5], count: 1, after: null },
      { kind: 'line', line: lines[6] }
    ]);
  });

  it('leaves the row of a prompt the server erased before writing', () => {
    const lines = [
      line('[HP=176/176]:', 'flush'),
      line('', 'repaint'),
      line('The effects of blur wear off.')
    ];
    expect(foldStatlines(lines, isStatline)).toEqual([
      { kind: 'fold', first: lines[0], last: lines[0], count: 1, after: null },
      { kind: 'line', line: lines[2] }
    ]);
  });

  it('starts a new row for a statline after a typed line', () => {
    const lines = [line('[HP=1/2]:', 'flush'), line('l'), line('[HP=1/2]:', 'flush')];
    expect(foldStatlines(lines, isStatline).map((one) => one.kind)).toEqual(['fold', 'fold']);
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

describe('the control sheet groups', () => {
  it('lists every switch but Auto under a group, and every group has a switch', () => {
    const grouped = AUTOMATION_SWITCH_NAMES.filter((name) => groupOf(name) !== null);
    expect(grouped).toHaveLength(AUTOMATION_SWITCH_NAMES.length - 1);
    expect(groupOf('automation')).toBeNull();
    for (const group of SWITCH_GROUPS) {
      expect(grouped.some((name) => groupOf(name) === group)).toBe(true);
    }
  });

  it('warns on a Safety switch that is off, and on nothing else', () => {
    expect(warnsOff('hangUp', false)).toBe(true);
    expect(warnsOff('hangUp', true)).toBe(false);
    expect(warnsOff('sneak', false)).toBe(false);
    expect(warnsOff('automation', false)).toBe(false);
  });
});
