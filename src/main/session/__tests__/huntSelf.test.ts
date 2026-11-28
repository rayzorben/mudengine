import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type CarriedItem, type CharacterState } from '../../../shared/character';
import { statedBasis, type StatedSheet } from '../../../shared/stated';
import { alignOf, factsOfCharacter } from '../huntSelf';

const item = (name: string, equipped: boolean, count?: number): CarriedItem => ({
  name,
  source: 'wire',
  slot: null,
  equipped,
  charges: null,
  ...(count === undefined ? {} : { count })
});

/** A character whose `stat`, `i` and `stat all` have all been read. */
function read(): CharacterState {
  const state: CharacterState = {
    ...EMPTY_CHARACTER,
    name: 'Festus',
    race: 'Kang',
    className: 'Paladin',
    vitals: { ...EMPTY_CHARACTER.vitals, hp: 800, hpMax: 853, mana: 152, manaMax: 191 },
    progress: {
      ...EMPTY_CHARACTER.progress,
      level: 55,
      strength: 150,
      agility: 119,
      intellect: 80,
      willpower: 80,
      health: 81,
      charm: 50,
      armourClass: 90,
      damageResist: 16,
      magicRes: 90,
      spellcasting: 181
    },
    inventory: {
      ...EMPTY_CHARACTER.inventory,
      items: [item('star helm', true), item('spade', false, 3)],
      encumbrance: 4434,
      encumbranceMax: 10620,
      listedAt: 1
    }
  };
  const sheet: StatedSheet = {
    against: null,
    healthRegen: 17,
    restingRegen: 51,
    baseManaRegen: 10,
    manaRegen: 12,
    versusEvil: 105,
    versusGood: 90,
    protectionFromEvil: 15,
    dodge: 34,
    rounds: {
      attack: {
        swings: 8.929,
        accuracy: 221,
        min: 21,
        max: 90,
        crits: 26,
        quickCrits: 8,
        perRound: 606
      },
      bash: {
        swings: 4.464,
        accuracy: 222,
        min: 57,
        max: 297,
        crits: null,
        quickCrits: null,
        perRound: 637
      }
    },
    printed: {
      attack: true,
      bash: true,
      smash: false,
      punch: false,
      kick: false,
      jumpkick: false,
      backstab: false
    },
    basis: statedBasis(state)
  };
  return { ...state, stated: [sheet] };
}

describe('the playing character as the hunting simulator reads it', () => {
  it('reads each fact off the state', () => {
    expect(factsOfCharacter(read())).toEqual({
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
      // `MA Regen: 10/12`'s second figure, the passive tick.
      manaRegen: 12,
      attack: { accuracy: 221, min: 21, max: 90, quick: 8, crits: 26 },
      smashRow: false,
      backstabRow: false,
      martial: [null, null, null],
      items: [
        { name: 'star helm', count: 1, worn: true },
        { name: 'spade', count: 3, worn: false }
      ]
    });
  });

  it('keeps what nobody has said as unknown, never 0', () => {
    const facts = factsOfCharacter(EMPTY_CHARACTER);
    expect(facts.level).toBeNull();
    expect(facts.stats).toEqual({
      str: null,
      agi: null,
      int: null,
      wil: null,
      hea: null,
      chm: null
    });
    expect(facts.maxHits).toBeNull();
    expect(facts.ac).toBeNull();
    expect(facts.encumbrance).toBeNull();
    expect(facts.attack).toBeNull();
    expect(facts.smashRow).toBeNull();
    expect(facts.backstabRow).toBeNull();
    expect(facts.prev).toBeNull();
    expect(facts.dodge).toBeNull();
    // A pack nobody has listed is not an empty one.
    expect(facts.items).toBeNull();
  });

  it('drops the attack row once the load it was computed at has moved', () => {
    const state = read();
    const heavier: CharacterState = {
      ...state,
      inventory: { ...state.inventory, encumbrance: 9000 }
    };
    // The control: the same sheet gives the row while the load stands.
    expect(factsOfCharacter(state).attack).not.toBeNull();
    expect(factsOfCharacter(heavier).attack).toBeNull();
  });

  it('says a swing is had or lacked once the table was read to its end', () => {
    expect(factsOfCharacter(read()).smashRow).toBe(false);
    expect(factsOfCharacter(EMPTY_CHARACTER).smashRow).toBeNull();
    const cut = read();
    const unfinished = { ...cut, stated: [{ ...cut.stated![0]!, printed: null }] };
    expect(factsOfCharacter(unfinished).smashRow).toBeNull();
  });

  it('drops the dodge once the load it was computed at has moved, and keeps Prev', () => {
    const state = read();
    const heavier: CharacterState = {
      ...state,
      inventory: { ...state.inventory, encumbrance: 9000 }
    };
    expect(factsOfCharacter(state).dodge).toBe(34);
    expect(factsOfCharacter(heavier).dodge).toBeNull();
    expect(factsOfCharacter(heavier).prev).toBe(15);
  });

  it('reads the alignment bands the item gates use', () => {
    expect(alignOf(null)).toBeNull();
    expect(alignOf('Saint')).toBe('good');
    expect(alignOf('Lawful')).toBe('good');
    expect(alignOf('Seedy')).toBe('neutral');
    expect(alignOf('Outlaw')).toBe('evil');
  });
});
