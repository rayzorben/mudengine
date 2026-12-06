import { describe, expect, it } from 'vitest';

import { worldOf } from './realmFile';
import { spellWordsOf } from '../spellWords';
import type { WorldSpell } from '../../../shared/world';

/** The walk down the table the index replaced: the first row of the name, else the first of the abbreviation. */
function walked(spells: readonly WorldSpell[], word: string): WorldSpell | null {
  const needle = word.trim().toLowerCase();
  if (needle.length === 0) return null;
  let byShort: WorldSpell | null = null;
  for (const spell of spells) {
    if (spell.name.toLowerCase() === needle) return spell;
    if (byShort === null && spell.short?.toLowerCase() === needle) byShort = spell;
  }
  return byShort;
}

function indexed(spells: readonly WorldSpell[], word: string): WorldSpell | null {
  const needle = word.trim().toLowerCase();
  if (needle.length === 0) return null;
  const words = spellWordsOf(spells);
  return words.byName.get(needle) ?? words.byShort.get(needle) ?? null;
}

/*
 * Two rows share a name, two share an abbreviation, one row's abbreviation is
 * another row's name, and that name sits later in the table than the
 * abbreviation: every way the first match can be the wrong row.
 */
const SPELLS: WorldSpell[] = [
  { id: 1, name: 'Bless', short: 'bles' },
  { id: 2, name: 'resist cold', short: 'rcol' },
  { id: 3, name: 'ice shield', short: 'rcol' },
  { id: 4, name: 'bless' },
  { id: 5, name: 'minor healing', short: 'heal' },
  { id: 6, name: 'heal', short: 'hea' },
  { id: 7, name: 'engine effect' },
  { id: 8, name: 'Blessed Light', short: 'BLLI' }
];

describe('spellWordsOf', () => {
  it('answers every word as a walk down the table does', () => {
    const asked = [
      ...SPELLS.flatMap((spell) => [spell.name, spell.short ?? '']),
      'BLESS',
      '  rcol ',
      'Heal',
      'hea',
      'bll',
      'blli',
      'bless ',
      'blessed',
      'no such spell',
      '',
      '   '
    ];
    for (const word of asked) expect(indexed(SPELLS, word), word).toBe(walked(SPELLS, word));
  });

  it('gives a shared word to the first row in table order, and a name before an abbreviation', () => {
    expect(indexed(SPELLS, 'bless')?.id).toBe(1);
    expect(indexed(SPELLS, 'rcol')?.id).toBe(2);
    // `heal` is row 5's abbreviation and row 6's name: the name is the spell.
    expect(indexed(SPELLS, 'heal')?.id).toBe(6);
  });
});

describe('WorldGraph.spellNamed', () => {
  const header = (spells: Array<Record<string, unknown>>) => ({ v: 4, spells });

  it("reads each realm's own table, and a second ask finds the same row", () => {
    const one = worldOf([], header([{ id: 10, n: 'bless', short: 'bles' }]));
    const other = worldOf(
      [],
      header([
        { id: 20, n: 'chant', short: 'bles' },
        { id: 21, n: 'bless' }
      ])
    );
    expect(one.spellNamed('bles')?.id).toBe(10);
    expect(one.spellNamed('BLESS')).toBe(one.spellNamed('bles'));
    expect(one.spellNamed('chant')).toBeNull();
    // Another realm's table answers for itself: nothing is kept across them.
    expect(other.spellNamed('bles')?.id).toBe(20);
    expect(other.spellNamed('bless')?.id).toBe(21);
    expect(other.spellNamed('  ')).toBeNull();
  });
});
