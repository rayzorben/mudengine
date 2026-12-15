import { describe, expect, it } from 'vitest';

import {
  EMPTY_CHARACTER,
  joinedTheParty,
  membersBelow,
  noStealth,
  partyMember,
  ratio,
  saysMore,
  sneakersHere,
  vitalLevel,
  type CharacterState,
  type PartyMember,
  type VitalThresholds
} from '../character';

const HALF_AND_QUARTER: VitalThresholds = { caution: 0.5, critical: 0.25 };

describe('ratio', () => {
  it('is null when either side is unknown', () => {
    expect(ratio(null, 100)).toBeNull();
    expect(ratio(50, null)).toBeNull();
  });

  it('refuses to divide by a zero or negative maximum', () => {
    expect(ratio(50, 0)).toBeNull();
    expect(ratio(50, -10)).toBeNull();
  });

  it('clamps overheal rather than reporting more than a full bar', () => {
    expect(ratio(120, 100)).toBe(1);
  });
});

describe('vitalLevel', () => {
  it('scales with the maximum rather than with a number of points', () => {
    // The same proportion at wildly different levels is the same level of
    // trouble. A fixed point threshold — `megamind-client`'s `health < 25` —
    // is "nearly dead" at level one and "a scratch" at level fifty.
    expect(vitalLevel(7, 30, HALF_AND_QUARTER)).toBe('critical');
    expect(vitalLevel(700, 3000, HALF_AND_QUARTER)).toBe('critical');
    expect(vitalLevel(25, 30, HALF_AND_QUARTER)).toBe('ok');
    expect(vitalLevel(2500, 3000, HALF_AND_QUARTER)).toBe('ok');
  });

  it('treats a threshold as inclusive, because that is how a player reads it', () => {
    expect(vitalLevel(25, 100, HALF_AND_QUARTER)).toBe('critical');
    expect(vitalLevel(50, 100, HALF_AND_QUARTER)).toBe('caution');
    expect(vitalLevel(51, 100, HALF_AND_QUARTER)).toBe('ok');
  });

  it('reports unknown, never critical, when the maximum has not been seen', () => {
    // The status line carries no maxima until the stat sheet has arrived. A bar
    // painted red because a number has not turned up yet is a lie, and it is
    // the specific lie that would make a player run from a fight they were winning.
    expect(vitalLevel(120, null, HALF_AND_QUARTER)).toBe('unknown');
    expect(vitalLevel(null, 300, HALF_AND_QUARTER)).toBe('unknown');
    expect(vitalLevel(null, null, HALF_AND_QUARTER)).toBe('unknown');
  });

  it('reports a class with no mana as unknown rather than empty', () => {
    expect(vitalLevel(null, null, HALF_AND_QUARTER)).toBe('unknown');
  });

  it('is critical at zero, which is the one time it certainly matters', () => {
    expect(vitalLevel(0, 300, HALF_AND_QUARTER)).toBe('critical');
  });

  it('takes the more urgent reading when thresholds are inverted', () => {
    // Config clamps this, but a caller passing literals should still not be
    // told a 10% bar is merely cautious.
    expect(vitalLevel(10, 100, { caution: 0.25, critical: 0.5 })).toBe('critical');
  });
});

describe('joinedTheParty', () => {
  const member = (name: string, invited = false): PartyMember =>
    partyMember(name, { health: 1, invited });

  const withParty = (...members: PartyMember[]): CharacterState => ({
    ...EMPTY_CHARACTER,
    party: { ...EMPTY_CHARACTER.party, members }
  });

  it('is true for somebody the listing names', () => {
    expect(joinedTheParty(withParty(member('Vaelor'), member('Soul')), 'Soul')).toBe(true);
  });

  it('ignores case and surrounding space, because the server is inconsistent about both', () => {
    expect(joinedTheParty(withParty(member('Soul')), '  soul ')).toBe(true);
  });

  /*
   * The safety property, and the whole reason the old `party` permission
   * ground was retired: an invitation is an offer nobody accepted, so if it
   * counted, `invite` would be the gesture by which anybody handed themselves
   * this character's party remotes.
   */
  it('is false for an outstanding invitation', () => {
    expect(joinedTheParty(withParty(member('Vaelor'), member('Rend', true)), 'Rend')).toBe(false);
  });

  it('is false with no party, for an unnamed asker, and for an empty name', () => {
    expect(joinedTheParty(EMPTY_CHARACTER, 'Rend')).toBe(false);
    expect(joinedTheParty(withParty(member('Soul')), null)).toBe(false);
    expect(joinedTheParty(withParty(member('Soul')), '   ')).toBe(false);
  });
});

/* Todo 831: whom a leader waits for. */
describe('membersBelow', () => {
  const member = (name: string, health: number | null, invited = false) =>
    partyMember(name, { health, invited });
  const party = (members: ReturnType<typeof member>[], here: string[]): CharacterState => {
    const state = structuredClone(EMPTY_CHARACTER);
    return {
      ...state,
      name: 'Vaelor',
      party: { ...state.party, members },
      room: {
        ...state.room,
        occupants: here.map((name) => ({ ...state.room.occupants[0]!, name }))
      }
    } as CharacterState;
  };

  it('names members here under the line, and nobody else', () => {
    const state = party(
      [
        member('Vaelor', 0.1),
        member('Soul', 0.3),
        member('Yang', 0.9),
        member('Festus', 0.2),
        member('Rend', 0.1, true),
        member('Death', null)
      ],
      ['Vaelor', 'Soul', 'Yang', 'Rend', 'Death']
    );
    // Festus walked out; Rend was only invited; Death's health is unstated.
    expect(membersBelow(state, 0.5)).toEqual(['Soul']);
    expect(membersBelow(state, 0)).toEqual([]);
  });
});

// Rayzor leading Brakkle, a Ninja, on Paradigm (2026-12-07).
describe('sneakersHere', () => {
  // Paradigm's rows: a Ninja carries ClassStealth, a Priest does not.
  const stealthClass = (className: string): boolean | null =>
    className === 'Ninja' ? true : className === 'Priest' ? false : null;
  const party = (following: string | null, ...members: PartyMember[]): CharacterState => {
    const state = structuredClone(EMPTY_CHARACTER);
    return {
      ...state,
      name: 'Rayzor',
      party: { ...state.party, following, members },
      room: {
        ...state.room,
        occupants: ['Rayzor', 'brakkle', 'Maude'].map((name) => ({
          ...state.room.occupants[0]!,
          name
        }))
      }
    } as CharacterState;
  };
  const ninja = partyMember('Brakkle', { className: 'Ninja' });

  it('names a joined member here whose class can sneak', () => {
    const priest = partyMember('Maude', { className: 'Priest' });
    expect(sneakersHere(party(null, partyMember('Rayzor'), ninja, priest), stealthClass)).toEqual([
      'Brakkle'
    ]);
  });

  it('names nobody while following, invited, away or of an unknown class', () => {
    expect(sneakersHere(party('Maude', ninja), stealthClass)).toEqual([]);
    const invited = partyMember('Brakkle', { className: 'Ninja', invited: true });
    expect(sneakersHere(party(null, invited), stealthClass)).toEqual([]);
    const away = partyMember('Yang', { className: 'Ninja' });
    expect(sneakersHere(party(null, away), stealthClass)).toEqual([]);
    const unread = partyMember('Brakkle', { className: 'Gypsy' });
    expect(sneakersHere(party(null, unread), stealthClass)).toEqual([]);
  });
});

// Rayzor, 2026-11-08: Heavy encumbrance put the sheet's Stealth at -63.
describe('noStealth', () => {
  it('rules out sneaking at 0 or below, and nothing on an unread sheet', () => {
    expect(noStealth({ stealthSkill: -63 })).toBe(true);
    expect(noStealth({ stealthSkill: 0 })).toBe(true);
    expect(noStealth({ stealthSkill: 1 })).toBe(false);
    expect(noStealth({ stealthSkill: null })).toBe(false);
  });
});

/* A status line restating the last one moves when the character was read and nothing else. */
describe('whether a state says more than another', () => {
  const read: CharacterState = { ...EMPTY_CHARACTER, lastStatusAt: 1_000, updatedAt: 1_000 };

  it('says no more where only when it was read moved', () => {
    expect(saysMore(read, read)).toBe(false);
    expect(saysMore(read, { ...read, lastStatusAt: 2_000, updatedAt: 2_000 })).toBe(false);
  });

  it('says more where any part is another object, whatever that part says', () => {
    expect(saysMore(read, { ...read, updatedAt: 2_000, vitals: { ...read.vitals, hp: 9 } })).toBe(
      true
    );
    // Each part is compared as the object it is: one built again counts as moved.
    expect(saysMore(read, { ...read, vitals: { ...read.vitals } })).toBe(true);
    expect(saysMore(read, { ...read, name: 'Festus' })).toBe(true);
  });

  /* Out of the realm the last status line is unknown again, and the first prompt back may restate the last. */
  it('says more where a stamp is read for the first time, or no longer read', () => {
    const unread: CharacterState = { ...read, lastStatusAt: null };
    expect(saysMore(unread, read)).toBe(true);
    expect(saysMore(read, unread)).toBe(true);
  });

  it('says more where a part is gone', () => {
    const { realm: _gone, ...without } = read;
    expect(saysMore(read, without as CharacterState)).toBe(true);
  });
});
