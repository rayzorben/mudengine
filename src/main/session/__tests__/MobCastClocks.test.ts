import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { MarkBook } from '../MarkBook';
import { Marks } from '../Marks';
import { CharacterTracker } from '../../parse/CharacterTracker';
import { Classifier } from '../../parse/Classifier';
import { actsOf, applyAct, readLine } from '../../parse/lineActs';
import { MessageBook, parseMessagesCsv } from '../../../shared/messages';
import {
  parseSpellMessagesCsv,
  SpellMessageBook,
  spellLoreOf
} from '../../../shared/spell-messages';
import type { WorldMob, WorldSpell } from '../../../shared/world';

/*
 * Soul against the beholder in the Hidden Bookroom (themajorbbs, 2026-12-27):
 * `st` gave his own buffs a time left and the beholder's slow, fear and hold
 * none. The rows are the realm's own.
 */
const SPELLS: Record<number, Partial<WorldSpell>> = {
  395: { name: 'hold person', duration: 4, durationGrowth: [1, 1] },
  396: { name: 'slow', duration: 20, durationGrowth: [1, 1] },
  397: { name: 'fear', duration: 10, durationGrowth: [1, 1] },
  479: { name: 'zaps', duration: 1, durationGrowth: [2, 1] },
  59: { name: 'slow', duration: 10 }
};
const cast = (spell: number, level: number) =>
  ({ kind: 'spell', chance: 0.2, castChance: 1, spell, level, energy: 333 }) as const;
const MOBS: Record<string, Pick<WorldMob, 'profiles'>> = {
  beholder: { profiles: [{ attacks: [cast(397, 27), cast(396, 1), cast(395, 1)], casts: [] }] },
  'shard creature': {
    profiles: [{ attacks: [], casts: [{ spell: 479, chance: 0.1, level: 15 }] }]
  },
  // Two of its spells print the one sentence and last different times.
  'grey mage': { profiles: [{ attacks: [cast(396, 1), cast(59, 1)], casts: [] }] }
};
const mobNamed = (name: string): WorldMob | undefined =>
  MOBS[name.toLowerCase().replace(/^(?:the |nasty )+/, '')] as WorldMob | undefined;

const HEADER = 'Name: Soul Guardian                    Lives/CP:      8/1';
const PROMPT = '[HP=572/649,MA=65/96]:';
const GAZE = 'An eyestalk of the beholder gazes at you!';

const shipped = (file: string): string =>
  fs.readFileSync(path.resolve('resources/world', file), 'utf8');
const messages = MessageBook.fromRows(parseMessagesCsv(shipped('messages.csv')));

function harness(speed = 1) {
  const rows = shipped('spell-messages.csv');
  const spellLore = spellLoreOf(
    SpellMessageBook.fromRows(parseSpellMessagesCsv(rows)),
    new SpellMessageBook()
  );
  const classifier = new Classifier(
    { present: () => ['beholder'], mob: mobNamed as never },
    (text) => spellLore.match(text),
    undefined,
    undefined,
    (text) => messages.match(text)
  );
  const book = new MarkBook({ lines: 100, changed: () => {} });
  const tracker = new CharacterTracker();
  const world = {
    mobAsPrinted: mobNamed,
    spellById: (id: number) => (SPELLS[id] ?? null) as WorldSpell | null
  };
  const marks = new Marks(
    { tracker, world: undefined, book, casts: { world, spellLore, speed: () => speed } },
    { enrich: () => true }
  );
  let seq = 0;
  /** The line at `seconds`, and the time left drawn after it. */
  const at = (seconds: number, text: string): number | undefined => {
    seq += 1;
    const read = readLine(classifier, {
      seq,
      at: 1_000_000 + seconds * 1000,
      text,
      plain: text,
      terminator: text === PROMPT ? 'flush' : 'newline'
    });
    const id = marks.markFor(read.block, read.batch);
    for (const act of actsOf(read)) applyAct(tracker, act);
    const mark = id === undefined ? undefined : book.painted([id])[0]?.mark;
    if (mark?.timeLeft !== undefined) expect(mark.label).toContain("the monster's cast");
    return mark?.timeLeft;
  };
  /** What an `st` at `seconds` draws after each effect it lists. */
  const sheet = (seconds: number, ...effects: string[]): Array<number | undefined> => {
    at(seconds, HEADER);
    const left = effects.map((effect) => at(seconds, effect));
    at(seconds, PROMPT);
    return left;
  };
  at(0, PROMPT);
  return { at, sheet, tracker };
}

describe('the time left on what a monster cast', () => {
  it('is on each effect of the sheet, from its landing and the level it was cast at', () => {
    const h = harness();
    h.at(0, GAZE);
    // The landing itself is drawn as printed: the time left is the sheet's.
    expect(h.at(0, 'You are afraid!')).toBeUndefined();
    h.at(5, GAZE);
    h.at(5, 'You feel slow!');
    h.at(7, GAZE);
    h.at(7, 'Your legs are paralyzed!');
    expect(h.sheet(9, 'You feel slow!', 'You are afraid!', 'Your legs are paralyzed!')).toEqual([
      59, 102, 13
    ]);
  });

  it('starts over at a second landing, and not at a step the hold refuses', () => {
    const h = harness();
    h.at(0, GAZE);
    h.at(0, 'Your legs are paralyzed!');
    h.at(4, PROMPT);
    h.at(4, 'Your legs are paralyzed!');
    expect(h.sheet(5, 'Your legs are paralyzed!')).toEqual([10]);
    h.at(10, GAZE);
    h.at(10, 'Your legs are paralyzed!');
    expect(h.sheet(11, 'Your legs are paralyzed!')).toEqual([14]);
  });

  it('goes with the ending, and once the longest it can last is over', () => {
    const h = harness();
    h.at(0, GAZE);
    h.at(0, 'You feel slow!');
    h.at(0, GAZE);
    h.at(0, 'Your legs are paralyzed!');
    expect(h.sheet(1, 'You feel slow!', 'Your legs are paralyzed!')).toEqual([62, 14]);
    h.at(2, 'You speed up.');
    expect(h.sheet(3, 'You feel slow!', 'Your legs are paralyzed!')).toEqual([undefined, 12]);
    expect(h.sheet(16, 'Your legs are paralyzed!')).toEqual([undefined]);
  });

  it('is the base length for a cast between rounds, whatever its level', () => {
    const h = harness();
    h.at(0, 'The nasty shard creature zaps you with a burst of energy!');
    h.at(0, 'You are stunned by electrical shock!');
    expect(h.sheet(1, 'You are stunned by electrical shock!')).toEqual([2]);
  });

  it('is left off where the realm does not settle it', () => {
    const h = harness();
    // Nothing printed before it says who cast it.
    h.at(0, PROMPT);
    h.at(0, 'You feel slow!');
    expect(h.sheet(1, 'You feel slow!')).toEqual([undefined]);
    h.at(2, 'Grey mage casts slow on you!');
    h.at(2, 'You feel slow!');
    expect(h.sheet(3, 'You feel slow!')).toEqual([undefined]);
    // The positive control, on the same sentence.
    h.at(4, GAZE);
    h.at(4, 'You feel slow!');
    expect(h.sheet(5, 'You feel slow!')).toEqual([62]);
  });

  it('goes when the character leaves the realm', () => {
    const h = harness();
    h.at(0, GAZE);
    h.at(0, 'You are afraid!');
    expect(h.sheet(1, 'You are afraid!')).toEqual([110]);
    h.tracker.leaveRealm();
    h.at(20, 'Auto-sensing...');
    h.at(30, PROMPT);
    expect(h.sheet(31, 'You are afraid!')).toEqual([undefined]);
  });

  it("runs at the realm's speed", () => {
    const h = harness(3);
    h.at(0, GAZE);
    h.at(0, 'You feel slow!');
    expect(h.sheet(1, 'You feel slow!')).toEqual([20]);
  });
});
