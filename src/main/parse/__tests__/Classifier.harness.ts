/**
 * Helpers for the Classifier tests.
 */
import { expect } from 'vitest';
import { Classifier } from '../Classifier';
import type { BlockType } from '../../../shared/blocks';
import type { StreamLine } from '../../../shared/types';

export let seq = 0;
/** A framed line as the tokenizer would produce it. */
export function line(plain: string, raw = plain): StreamLine {
  seq += 1;
  return { seq, at: 1_700_000_000_000 + seq, text: raw, plain, terminator: 'newline' };
}

/**
 * A realm that names the monsters these tests use.
 *
 * A combat line's verb is realm data, so nothing in the grammar says where the
 * monster's name stops — see the note beside `mob-hits` in `patterns.ts`. The
 * classifier is handed a lookup for exactly that, and one without it classifies
 * the line and names nobody, which is the honest degradation rather than the
 * behaviour under test.
 */
export const KNOWN = new Set([
  'orc rogue',
  'giant rat',
  'cave rat',
  'massive ice dragon',
  'big cave worm',
  'orc shaman',
  'moaning spirit'
]);
export const NAMES = {
  present: () => [],
  mob: (name: string) =>
    KNOWN.has(name.toLowerCase())
      ? ({ disposition: 'hostile', uncertain: false, costly: 'never' } as const)
      : undefined
};

export function classify(plain: string, raw?: string) {
  return new Classifier(NAMES).classify(line(plain, raw)).block;
}

/** Asserts the type and returns the groups, so tests read as one statement. */
export function expectType(plain: string, type: BlockType, raw?: string): Record<string, string> {
  const block = classify(plain, raw);
  expect(block.type, `${JSON.stringify(plain)} -> ${block.type}`).toBe(type);
  return block.groups;
}

/*
 * `abil`, captured from this client's own recorded session (2026-09-07,
 * orohost, `2026-09-07_14-46-24_festus.log`) and reproduced verbatim below.
 * The listing is GreaterMUD's alone and it is the only place on the wire a
 * quest counter is ever stated.
 */
export const ABIL = [
  'Race',
  'ImmuPoison(21)             100',
  'DR(7)                      10',
  'AC(2)                      50',
  '',
  'Class',
  'Bash(31)                   0',
  '',
  'Worn Items',
  'AC(2)                      510',
  'DR(7)                      73',
  'Stealth(27)                -17',
  'PercentSpell(114)          40',
  '',
  'Spell effects',
  'NotEvil(111)               10',
  'DescMsg(115)               21207',
  '',
  'GrantedAbilities',
  'GoodQuest(126)             4',
  ''
];

/*
 * `stat all`, verbatim from the wire: the user's own paste (Festus on
 * Paradigm, 2026-09-18), with the attack rows of two sheets run against a
 * monster (Festus, 2026-09-06 and 2026-09-07) beside it below.
 */
export const STAT_ALL = [
  'Name: Festus                                     Illu:           25',
  'HP Regen:   6/18       AC vs Evil:  68           Cold Resist:     0',
  'MA Regen:   3/3        Shadow:       0           Water Resist:    0',
  'Max HP:    45          Party:        0           Fire Resist:    10',
  'Max Mana:   5          Prev:        10           Stone Resist:    0',
  'Encum:      0          Prgd:         0           Lit Resist:      0',
  '                       vs Good:     58           Dodge:          13',
  '                                                 Crits:           3',
  '                                                 Spell Damage:    0',
  'Attacks:',
  'Type        Swings   Accy   Min   Max   QnD(Total)   Avg/Rnd(+xtra)',
  'Attack       3.584    105     8    25     0(3)            65(67)  ',
  'Bash         1.792    105    22    82                     93(94)  ',
  '',
  'Spells:                               ',
  'Short Name   Casts   Diff   Min   Max                Avg/Rnd',
  '                 1    100     5    25                     15',
  'mace             1    100     1     3                      2'
];

/** Replaces `seq` for the rest of a test; a test file cannot assign an import. */
export function setSeq(value: typeof seq): void {
  seq = value;
}
