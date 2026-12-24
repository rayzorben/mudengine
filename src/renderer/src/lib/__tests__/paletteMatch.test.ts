import { describe, expect, it } from 'vitest';

import { markTyped, matchCommands, type Matchable } from '../paletteMatch';

const command = (id: string, label: string, keywords?: string[]): Matchable & { id: string } => ({
  id,
  label,
  keywords
});

const COMMANDS = [
  command('loops', 'Loops: find one to walk', ['loop', 'loops', 'grind']),
  command('settings', 'Settings: add or edit a character…', ['settings', 'password']),
  command('build', 'Building a loop on the map', ['draw']),
  command('debug', 'Show the debug window', ['debug', 'raw']),
  command('bug', 'Save a bug report', ['bug', 'report', 'problem']),
  command('focus', 'Put the cursor back in the console', ['caret']),
  command('help', 'Help', ['manual', '?']),
  command('themes', 'Themes', ['theme', 'dark']),
  command('theme:dark', 'Theme: Dark', ['theme']),
  command('loop:forest', 'Loop: Forest', ['loop'])
];

const found = (typed: string): string[] =>
  matchCommands(COMMANDS, typed).matched.map((entry) => entry.id);

describe('the commands a typed line finds', () => {
  it('lists a whole word above the same letters inside another', () => {
    expect(found('bug')).toEqual(['bug', 'debug']);
  });

  it('finds the words in any order, wherever each one is', () => {
    expect(found('report bug')).toEqual(['bug']);
    expect(found('save bug')).toEqual(['bug']);
    expect(found('report a problem')).toEqual(['bug']);
    expect(found('bug password')).toEqual([]);
  });

  it('finds a command through a typo, and says it is a guess', () => {
    expect(matchCommands(COMMANDS, 'setings')).toMatchObject({ guessed: true });
    expect(found('setings')).toEqual(['settings']);
    expect(found('reprot bug')).toEqual(['bug']);
  });

  it('offers no guess beside a command that holds the word', () => {
    // `bug` is `building` with letters left out.
    expect(found('bug')).not.toContain('build');
    expect(matchCommands(COMMANDS, 'bug').guessed).toBe(false);
    expect(matchCommands(COMMANDS, 'black')).toMatchObject({ guessed: true });
  });

  it('keeps the order commands came in where they match alike', () => {
    expect(found('loop')).toEqual(['loops', 'build', 'loop:forest']);
  });

  it('puts a label typed in full first', () => {
    expect(found('theme: dark')).toEqual(['theme:dark', 'themes']);
  });

  it('lists every command for an empty line, and finds a keyword that is only a sign', () => {
    expect(found('  ')).toHaveLength(COMMANDS.length);
    expect(found('?')).toEqual(['help']);
    expect(matchCommands(COMMANDS, 'zzzz')).toEqual({ matched: [], guessed: false });
  });
});

describe('the letters marked in a label', () => {
  const marked = (label: string, typed: string): string[] =>
    markTyped(label, typed).flatMap((part) => (part.typed ? [part.text] : []));

  it('marks each typed word where it stands, whatever its case, and leaves the label whole', () => {
    expect(marked('Save a bug report', 'REPORT bug')).toEqual(['bug', 'report']);
    expect(marked('Show the debug window', 'bug')).toEqual(['bug']);
    const parts = markTyped('Save a bug report', 'bug');
    expect(parts.map((part) => part.text).join('')).toBe('Save a bug report');
  });

  it('marks nothing for a word the label does not hold, or a line with none', () => {
    expect(marked('Theme', 'colour')).toEqual([]);
    expect(markTyped('Theme', '')).toEqual([{ text: 'Theme', typed: false }]);
    expect(marked('Help', '?')).toEqual([]);
  });
});
