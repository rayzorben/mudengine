import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { readHuntCharacter, readHuntGear } from '../../../shared/huntCharacter';
import type { HuntData } from '../../../shared/huntData';
import { characterFromFacts } from '../../../shared/huntFacts';
import { factsFromPaste } from '../../../shared/huntPaste';
import { huntTablesIn } from '../huntTables';

/*
 * The planner page made its Festus from one paste of `i`, `stat` and `st a`.
 * This holds the client's derivation to the character and gear the page saved
 * from it (`hunt-parity.json`, `festus-solo`).
 */
const paste = fs.readFileSync(path.join(__dirname, 'hunt-facts-festus.txt'), 'utf8');
const parity = JSON.parse(fs.readFileSync(path.join(__dirname, 'hunt-parity.json'), 'utf8')) as {
  cases: Array<{ id: string; members: Array<{ char: unknown; gear: unknown }> }>;
};
const saved = parity.cases.find((one) => one.id === 'festus-solo')?.members[0];
const tables = huntTablesIn(path.resolve('resources/world/paradigm.jsonl.gz'));

/** The page's new character, with the alignment its Festus was given by hand. */
const blank = readHuntCharacter({
  level: 1,
  cls: 1,
  race: 1,
  align: 'good',
  base: { str: 50, agi: 50, int: 50, wil: 50, hea: 50, chm: 50 },
  healEvery: 3,
  mpRest: ''
});

function data(): HuntData {
  if (tables === null) throw new Error('the shipped Paradigm world has no hunt tables');
  return { ...tables, lairs: tables.lairs.map((lair) => ({ ...lair, lw: 0 })), loops: [] };
}

describe('a character worked back from a pasted sheet', () => {
  it('reads what the paste states', () => {
    const facts = factsFromPaste(data(), paste);
    expect(facts).toMatchObject({
      name: 'Festus',
      level: 55,
      className: 'Paladin',
      raceName: 'Kang',
      stats: { str: 150, agi: 119, int: 80, wil: 80, hea: 81, chm: 50 },
      maxHits: 853,
      maxMana: 191,
      ac: 90,
      dr: 16,
      magicRes: 90,
      spellcasting: 181,
      encumbrance: 4434,
      encumbranceMax: 10620,
      prev: 15,
      dodge: 34,
      // `MA Regen:  10/12`: the second figure is the passive tick, with the gear's bonus.
      manaRegen: 12,
      attack: { accuracy: 221, min: 21, max: 90, quick: 8, crits: 26 },
      smashRow: false,
      backstabRow: false,
      martial: [null, null, null]
    });
    expect(facts.items).toHaveLength(26);
    expect(facts.items?.[0]).toEqual({ name: 'star helm', count: 1, worn: true });
    expect(facts.items?.[25]).toEqual({ name: 'spade', count: 3, worn: false });
  });

  it("gives the planner's Festus", () => {
    const D = data();
    const derived = characterFromFacts(D, blank, {}, factsFromPaste(D, paste));
    expect(derived.gear).toEqual(readHuntGear(saved?.gear));
    /*
     * The page read `MA Regen: 10/12`'s first figure as the passive tick and
     * saved a -2 to take the gear's bonus back off the 12 its own sheet works
     * out; the passive tick is the second figure, so nothing is taken off.
     */
    const page = readHuntCharacter(saved?.char);
    expect(page.adj.mpRegen).toBe(-2);
    expect(derived.char).toEqual({ ...page, adj: { ...page.adj, mpRegen: 0 } });
    expect(derived.missing).toEqual([]);
    expect(derived.found.map((one) => one.kind)).toEqual([
      'level',
      'class',
      'race',
      'worn',
      'stats',
      'weight',
      'hits',
      'armour',
      'magicRes',
      'mana',
      'spellcasting',
      'attack',
      'prev'
    ]);
  });

  it('takes quick and deadly from its own swing where a source keeps only the total', () => {
    const D = data();
    const facts = factsFromPaste(D, paste);
    if (facts.attack === null) throw new Error('the paste has an Attack row');
    const live = { ...facts, attack: { ...facts.attack, quick: null } };
    expect(characterFromFacts(D, blank, {}, live).char.adj.crit).toBe(
      characterFromFacts(D, blank, {}, facts).char.adj.crit
    );
  });

  it('leaves what the facts do not state as it was', () => {
    const D = data();
    const nothing = factsFromPaste(D, 'You are in a small room.');
    expect(nothing.items).toBeNull();
    expect(nothing.smashRow).toBeNull();
    const derived = characterFromFacts(D, blank, { head: 1526 }, nothing);
    expect(derived.char).toEqual(blank);
    expect(derived.gear).toEqual({ head: 1526 });
    expect(derived.found).toEqual([]);
  });

  it('names a worn item the data does not hold', () => {
    const D = data();
    const facts = factsFromPaste(D, 'You are carrying helm of nowhere (Head), 2 spade.');
    expect(characterFromFacts(D, blank, {}, facts).missing).toEqual(['helm of nowhere']);
  });
});
