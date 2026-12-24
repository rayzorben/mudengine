import { describe, expect, it } from 'vitest';

import type { Command } from '../paletteCommand';
import { foundRows, listRows, opensList, pageRows, type PaletteRow } from '../paletteRows';

const command = (id: string, more: Partial<Command> = {}): Command => ({
  id,
  icon: 'search',
  label: id,
  section: 'look',
  run: () => undefined,
  ...more
});

const COMMANDS = [
  command('route', { section: 'go' }),
  command('theme:nord', { searchOnly: true, label: 'Theme: Nord' }),
  command('tabs:left', {
    label: 'Tabs left',
    choice: { list: 'tabs', name: 'Left', current: true }
  }),
  command('times'),
  command('tabs:top', { label: 'Tabs top', choice: { list: 'tabs', name: 'Top', current: false } }),
  command('console:theme', { choice: { list: 'console', name: 'Follow', current: true } })
];
const NONE: ReadonlySet<string> = new Set();
const ids = (rows: readonly PaletteRow[]): string[] => rows.map((row) => row.id);
const found = (query: string, pinned = NONE): string[] =>
  foundRows(COMMANDS, pinned, query, [], true).flatMap((block) => ids(block.rows));

describe('the rows of a section', () => {
  it('lists its commands, each list as one row where its first choice stands', () => {
    expect(ids(pageRows(COMMANDS, 'look', NONE))).toEqual(['list:tabs', 'times']);
    expect(ids(pageRows(COMMANDS, 'go', NONE))).toEqual(['route']);
  });

  it('says the choice in force on a list row, or how many there are to pick from', () => {
    const value = (commands: Command[]) => pageRows(commands, 'look', NONE).find(opensList)?.value;
    expect(value(COMMANDS)).toBe('Left');
    const loops = ['a', 'b'].map((name) => command(name, { choice: { list: 'loops', name } }));
    expect(value(loops)).toBe('2');
  });

  it('keeps a pinned command in its section too', () => {
    const pinned = new Set(['times', 'theme:nord']);
    expect(ids(pageRows(COMMANDS, 'pinned', pinned))).toEqual(['theme:nord', 'times']);
    expect(ids(pageRows(COMMANDS, 'look', pinned))).toContain('times');
  });

  it('calls each choice of an opened list by its own name', () => {
    expect(listRows(COMMANDS, 'tabs').map((row) => row.label)).toEqual(['Left', 'Top']);
  });
});

describe('the rows a typed line finds', () => {
  it('finds a command its section does not list, and a choice without opening its list', () => {
    expect(found('nord')).toEqual(['theme:nord']);
    expect(found('tabs top')).toEqual(['tabs:top']);
  });

  it('leads with the pinned one where two match alike', () => {
    expect(found('tabs').slice(-2)).toEqual(['tabs:left', 'tabs:top']);
    expect(found('tabs', new Set(['tabs:top']))[0]).toBe('tabs:top');
  });
});
