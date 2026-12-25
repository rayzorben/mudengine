/**
 * An onset sentence several spells share, read through the shipped tables and
 * a realm holding the rows Paradigm and MajorMUD both state for them.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { CharacterState } from '../../../shared/character';
import { MessageBook, parseMessagesCsv } from '../../../shared/messages';
import {
  parseSpellMessagesCsv,
  SpellMessageBook,
  spellLoreOf
} from '../../../shared/spell-messages';
import { CharacterTracker } from '../CharacterTracker';
import { Classifier } from '../Classifier';
import { actsOf, applyAct, readLine } from '../lineActs';
import { worldOf } from '../../world/__tests__/realmFile';

const shippedFile = (name: string): string =>
  fs.readFileSync(path.resolve('resources/world', name), 'utf8');
const messages = MessageBook.fromRows(parseMessagesCsv(shippedFile('messages.csv')));
const spellRows = parseSpellMessagesCsv(shippedFile('spell-messages.csv'));

const world = worldOf([], {
  v: 43,
  spells: [
    { id: 57, n: 'speed', dur: 20, ab: [[87, 0]] },
    { id: 73, n: 'black wind', dur: 10, ab: [[107, 0]] },
    { id: 106, n: 'way of the mantis', dur: 20, ab: [[87, 85]] },
    { id: 169, n: 'mirrored shield', dur: 20, ab: [[107, 0]] },
    { id: 283, n: 'wind of haste', dur: 20, ab: [[87, 0]] },
    // `You feel ill.`: two poisons and one that is not.
    { id: 80, n: 'bites', dur: 20, ab: [[19, 2]] },
    { id: 704, n: 'poison', dur: 20, ab: [[19, 2]] },
    { id: 341, n: 'green beam', dur: 20, ab: [[3, 5]] },
    // `You feel dizzy and weak!` on MajorMUD: a poison, a confusion, a harmless potion.
    { id: 238, n: 'spits', dur: 20, ab: [[19, 1]] },
    { id: 1163, n: 'rainbow2', dur: 20, ab: [[71, 50]] },
    { id: 1131, n: 'sickly green potion', dur: 20, ab: [[3, 5]] }
  ]
});

const PROMPT = '[HP=402/402,MA=246/266]:';
const WIND = 'A cool wind blows around you!';

/** The state after these lines, each a second after the last. */
function after(...lines: string[]): CharacterState {
  const lore = spellLoreOf(SpellMessageBook.fromRows(spellRows), new SpellMessageBook());
  const tracker = new CharacterTracker(world, undefined, undefined, undefined, undefined, lore);
  const classifier = new Classifier(
    {
      present: () => tracker.current.room.occupants.map((who) => who.name),
      mob: (name) => world.mob(name)
    },
    (text) => lore.match(text),
    undefined,
    undefined,
    (text) => messages.match(text)
  );
  for (const [index, plain] of [PROMPT, ...lines].entries()) {
    const at = 1_700_000_000_000 + index * 1000;
    const line = { seq: index + 1, at, text: plain, plain, terminator: 'newline' as const };
    for (const act of actsOf(readLine(classifier, line))) applyAct(tracker, act);
  }
  return tracker.current;
}

describe('an onset sentence several spells share', () => {
  it('is the spell its landing line belongs to, so a wind of haste blinds nobody', () => {
    const s = after('Zooper makes a sweeping gesture!', WIND, 'You feel fast!');
    expect(s.buffs.map((buff) => [buff.spell, buff.candidates])).toEqual([
      ['wind of haste', undefined]
    ]);
    expect(s.afflictions.blind).toBe('unknown');
  });

  it('leaves a landing line too old to be this onset’s out of it', () => {
    const s = after(WIND, 'Hello.', 'Hello.', 'Hello.', 'You feel fast!');
    expect(s.buffs[0]?.candidates).toContain('mirrored shield');
  });

  it('with no landing line, is not blindness for the one spell in it that blinds', () => {
    const s = after('You feel fast!');
    expect(s.buffs[0]?.candidates).toContain('mirrored shield');
    expect(s.afflictions.blind).toBe('unknown');
  });

  it('is still the condition most of its spells turn on', () => {
    expect(after('You feel ill.').afflictions.poisoned).toBe('yes');
  });

  it('is every condition its spells turn on where most of them harm', () => {
    const { poisoned, confused } = after('You feel dizzy and weak!').afflictions;
    expect([poisoned, confused]).toEqual(['yes', 'yes']);
  });

  it('is not named by a spell landing on somebody else', () => {
    const s = after('A cool wind blows throughout the room!', 'You feel fast!');
    expect(s.buffs[0]?.candidates).toContain('mirrored shield');
  });

  it('is the spell the cast before it names, blinding or not', () => {
    const cast = (spell: string): CharacterState =>
      after(`Zooper casts ${spell} on you!`, 'You feel fast!');
    expect(cast('mirrored shield').afflictions.blind).toBe('yes');
    expect(cast('speed').afflictions.blind).toBe('unknown');
  });

  it('does not hide a real blindness', () => {
    expect(after(WIND, 'You are blind!').afflictions.blind).toBe('yes');
  });
});
