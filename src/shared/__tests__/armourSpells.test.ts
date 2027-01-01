import { describe, expect, it } from 'vitest';

import { armourSpells, type ArmourSpellsInput } from '../armourSpells';
import type { BlessingConfig } from '../blessings';
import type { WorldSpell } from '../world';

/** The stock MajorMUD rows (`resources/world/majormud.jsonl.gz`), the figures this reads. */
const spell = (
  id: number,
  name: string,
  mana: number,
  duration: number,
  power: [number, number],
  abilities: Array<[number, number]>,
  targets = 1
): WorldSpell => ({ id, name, level: 1, mana, duration, power, abilities, targets });

const SPELLS: readonly WorldSpell[] = [
  // Dodge; the wire keeps mageshield up through it (Rayzor on MajorBBS, 2027-01-01).
  spell(129, 'blur', 4, 70, [5, 5], [[34, 0]], 2),
  spell(4, 'ethereal shield', 6, 60, [3, 3], [[10, 0], [7, 10], [122, 132]]), // prettier-ignore
  spell(132, 'mageshield', 10, 60, [7, 7], [[2, 0], [7, 10], [122, 4]]), // prettier-ignore
  spell(52, 'magic armour', 6, 60, [5, 5], [[7, 0], [2, 5]]), // prettier-ignore
  spell(405, 'chaos shield', 16, 60, [-50, 50], [[72, 10], [2, 5], [7, 0]], 2), // prettier-ignore
  spell(1004, 'manashield', 25, 5, [0, 0], [[7, 50], [2, 15]]), // prettier-ignore
  spell(148, 'holy armour', 10, 60, [2, 2], [[2, 0], [111, 0], [122, 149]]), // prettier-ignore
  spell(20, 'holy aura', 15, 60, [10, 10], [[24, 0]], 13),
  spell(103, 'way of the boar', 4, 20, [15, 15], [[106, 0], [2, -5]]), // prettier-ignore
  spell(105, 'way of the monkey', 3, 40, [5, 5], [[34, 0], [2, 1]]), // prettier-ignore
  spell(297, 'way of the tortoise', 3, 45, [10, 10], [[7, 0]])
];

const row = (name: string, minMana = 0): BlessingConfig => ({
  spell: name,
  target: 'self',
  minMana,
  prioritizeOverHeal: false,
  inCombat: true,
  whileResting: false
});

function kept(
  book: string[],
  over: Partial<ArmourSpellsInput> = {}
): ReturnType<typeof armourSpells> {
  return armourSpells({
    book: book.map((name) => ({ name, short: null, level: 1 })),
    level: 30,
    alignment: null,
    buffs: [],
    kept: [],
    own: [],
    minMana: 0.3,
    spellOf: (name) => SPELLS.find((each) => each.name === name) ?? null,
    ...over
  });
}

const names = (found: ReturnType<typeof armourSpells>): string[] =>
  found.rows.map((each) => each.spell);

describe('the armour spells kept up', () => {
  it('are the best of a set that cancel each other, and every one that cancels nothing', () => {
    const found = kept(['blur', 'ethereal shield', 'magic armour', 'mageshield']);
    expect(names(found).sort()).toEqual(['blur', 'mageshield', 'magic armour']);
    expect(found.rows.every((each) => each.minMana === 0.3)).toBe(true);
    expect(found.passed).toEqual([
      { spell: 'ethereal shield', why: { kind: 'cancels', other: 'mageshield' } }
    ]);
  });

  it('give way to the rows cast anyway and to what is up', () => {
    expect(names(kept(['mageshield', 'blur'], { kept: [row('ethereal shield')] }))).toEqual([
      'blur'
    ]);
    expect(names(kept(['mageshield'], { buffs: [{ spell: 'ethereal shield' }] }))).toEqual([]);
    // Listed already: one row, the player's.
    expect(names(kept(['mageshield'], { kept: [row('mageshield', 0.1)] }))).toEqual([]);
  });

  it('leave out a short one, a party one and one that takes armour off', () => {
    expect(
      names(kept(['manashield', 'holy aura', 'way of the boar', 'chaos shield', 'magic armour']))
    ).toEqual(['magic armour']);
  });

  it("are a Mystic's dodge and damage resistance too", () => {
    expect(names(kept(['way of the tortoise', 'way of the monkey', 'way of the boar']))).toEqual([
      'way of the tortoise',
      'way of the monkey'
    ]);
  });

  it('leave out a spell the alignment cannot cast, and cast it while the alignment is unread', () => {
    expect(names(kept(['holy armour'], { alignment: 'FIEND' }))).toEqual([]);
    expect(names(kept(['holy armour']))).toEqual(['holy armour']);
  });
});
