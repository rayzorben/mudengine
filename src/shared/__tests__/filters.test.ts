import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

import { DEFAULT_CONFIG, normalizeConfig } from '../config';
import {
  activeFilters,
  asLineFilters,
  DEFAULT_FILTERS,
  filterAnswer,
  filterFaults,
  statedFilters,
  writtenFilters,
  type FilterRefusal
} from '../filters';

describe('the rows the settings page edits', () => {
  it('reads the file as stated, a refused entry included, and says why by its row', () => {
    const rows = statedFilters([
      { name: 'ok', line: 'a' },
      'not an entry',
      { name: 'broken', line: '(' },
      { name: '', line: '' },
      { name: 'broken above', line: 'a', above: '[', enabled: false }
    ]);
    expect(rows.map((row) => row.name)).toEqual(['ok', 'broken', '', 'broken above']);
    expect(rows[3]).toEqual({ name: 'broken above', enabled: false, line: 'a', above: '[' });
    // The blank row is not written, and the faults still name the rows as the page draws them.
    expect(writtenFilters(rows)).toHaveLength(3);
    expect([...filterFaults(rows)]).toEqual([
      [1, 'line'],
      [3, 'above']
    ]);
  });

  it('writes the shipped list back as the template states it', () => {
    expect(asLineFilters(writtenFilters(statedFilters(DEFAULT_FILTERS)))).toEqual(DEFAULT_FILTERS);
  });
});

// The lines as the OCI captures of 2026-12-11 framed them, colours stripped.
const STARS = '***';
const CONNECTED = 'bbs.starbase21.net (StarBase 21) just connected to WorldLink!';
const DISCONNECTED = 'tnf-bbs.net (The Noise Forest BBS) just disconnected from WorldLink!';
const BLANK_BOARD = ' ( ) just disconnected from WorldLink!';

describe('the shipped WorldLink filter', () => {
  const shipped = activeFilters(DEFAULT_FILTERS);

  it('holds the stars and leaves them out with the notice under them', () => {
    expect(filterAnswer(shipped, STARS, null)).toEqual({ kind: 'hold' });
    for (const notice of [CONNECTED, DISCONNECTED, BLANK_BOARD]) {
      expect(filterAnswer(shipped, notice, STARS)).toEqual({
        kind: 'drop',
        by: 'WorldLink',
        withAbove: true
      });
    }
  });

  it('leaves the notice out alone when the stars were printed on the prompt row', () => {
    const prompt = '[HP=424/494,MA=84/84,Exp=154582196,Need=12379704,Wealth=2488000]:***';
    expect(filterAnswer(shipped, prompt, null)).toEqual({ kind: 'pass' });
    expect(filterAnswer(shipped, CONNECTED, null)).toEqual({
      kind: 'drop',
      by: 'WorldLink',
      withAbove: false
    });
    expect(filterAnswer(shipped, CONNECTED, prompt)).toEqual({
      kind: 'drop',
      by: 'WorldLink',
      withAbove: false
    });
  });

  it('passes what only looks like it', () => {
    // Positive control: the notice itself is taken.
    expect(filterAnswer(shipped, CONNECTED, null).kind).toBe('drop');
    for (const line of [
      'Soul just disconnected!!!',
      'Yang gossips: bbs.x.net (X) just connected to WorldLink!',
      'You say "just connected to WorldLink!"',
      '*** Stars with words ***',
      'Obvious exits: north, south'
    ]) {
      expect(filterAnswer(shipped, line, null)).toEqual({ kind: 'pass' });
    }
  });

  it('is what the options template states', () => {
    const template = parse(
      fs.readFileSync(path.resolve(__dirname, '../../../resources/config/default.yaml'), 'utf8')
    ) as Record<string, unknown>;
    expect(asLineFilters(template['filters'])).toEqual(DEFAULT_FILTERS);
  });
});

describe('a stated list of filters', () => {
  it('loads a whole entry, on unless it says otherwise, with no line above', () => {
    expect(asLineFilters([{ name: ' Weather ', line: '^The sky darkens\\.$' }])).toEqual([
      { name: 'Weather', enabled: true, line: '^The sky darkens\\.$', above: null }
    ]);
    expect(asLineFilters([{ line: 'x', enabled: false }])[0]?.enabled).toBe(false);
  });

  it('leaves out an entry whose pattern is missing, blank or does not compile, and says which', () => {
    const refused: FilterRefusal[] = [];
    const loaded = asLineFilters(
      [
        { name: 'kept', line: 'a' },
        { name: 'no line' },
        { name: 'blank', line: '' },
        { name: 'broken', line: '(' },
        { name: 'broken above', line: 'a', above: '[' },
        'not an entry'
      ],
      (refusal) => refused.push(refusal)
    );
    expect(loaded.map((filter) => filter.name)).toEqual(['kept']);
    expect(refused.map(({ at, fault }) => [at, fault])).toEqual([
      [1, 'line'],
      [2, 'line'],
      [3, 'line'],
      [4, 'above'],
      [5, 'line']
    ]);
  });

  it('tests nothing for a filter that is off', () => {
    const off = activeFilters([{ ...DEFAULT_FILTERS[0]!, enabled: false }]);
    // Positive control: on, the same filter takes the line.
    expect(filterAnswer(activeFilters(DEFAULT_FILTERS), CONNECTED, null).kind).toBe('drop');
    expect(filterAnswer(off, CONNECTED, null)).toEqual({ kind: 'pass' });
    expect(filterAnswer(off, STARS, null)).toEqual({ kind: 'pass' });
  });

  it('leaves the line above out only for the filter that names it', () => {
    const two = activeFilters([
      { name: 'a', enabled: true, line: '^notice$', above: '^---$' },
      { name: 'b', enabled: true, line: '^other$', above: null }
    ]);
    expect(filterAnswer(two, 'notice', '---')).toEqual({ kind: 'drop', by: 'a', withAbove: true });
    expect(filterAnswer(two, 'other', '---')).toEqual({ kind: 'drop', by: 'b', withAbove: false });
  });
});

describe('the options file', () => {
  it('has the shipped filters where it states none, and its own list where it states one', () => {
    expect(normalizeConfig({}).filters).toEqual(DEFAULT_FILTERS);
    expect(DEFAULT_CONFIG.filters).toEqual(DEFAULT_FILTERS);
    expect(normalizeConfig({ filters: [] }).filters).toEqual([]);
    expect(normalizeConfig({ filters: [{ name: 'x', line: 'y' }] }).filters).toEqual([
      { name: 'x', enabled: true, line: 'y', above: null }
    ]);
  });
});
