import { describe, expect, it } from 'vitest';

import { character, data, savedCharacter, self } from './fixtures/hunt';
import {
  activeGear,
  blankCharacter,
  freshId,
  membersOf,
  othersOf,
  ratedOf,
  recordFor,
  SELF_ID,
  withCharacter,
  withoutCharacter,
  withoutSet,
  withParty,
  withSet,
  withSetAt
} from '../huntRated';
import { asHuntSaved, HUNT_SAVED_LIMITS, NO_HUNT_SAVED, type HuntSaved } from '@shared/huntSaved';

const WEARING = 'Wearing now';
const saved = (...chars: HuntSaved['chars']): HuntSaved => ({ ...NO_HUNT_SAVED, chars });

describe('who the hunting card rates', () => {
  it('rates the character on the tab from the game alone where nothing is saved', () => {
    const rated = ratedOf(SELF_ID, self(), 'Festus', NO_HUNT_SAVED, WEARING);
    expect(rated).toMatchObject({ self: true, name: 'Festus', record: null, active: 0 });
    expect(rated.sets).toEqual([{ name: WEARING, gear: { head: 10 } }]);
  });

  it('has no sheet for the character on the tab until the game gives one', () => {
    const rated = ratedOf(SELF_ID, null, 'Festus', NO_HUNT_SAVED, WEARING);
    expect(rated.char).toBeNull();
    expect(rated.name).toBe('Festus');
    expect(membersOf(rated, NO_HUNT_SAVED, {})).toBeNull();
  });

  it('takes how the tab character fights, and its other sets, from the saved one of its name', () => {
    const own = savedCharacter({
      id: 'me',
      name: 'festus',
      char: character({ level: 3, restFrom: 60, smash: true, attack: 'bash' }),
      sets: [
        { name: 'Stale', gear: { head: 11 } },
        { name: 'Best at the pit', gear: { head: 11 } }
      ],
      active: 1,
      lair: '2-5-5'
    });
    const rated = ratedOf(SELF_ID, self(), 'Festus', saved(own), WEARING);
    // The sheet is the game's: level 20, never the saved copy's 3.
    expect(rated.char).toMatchObject({ level: 20, restFrom: 60, smash: true, attack: 'bash' });
    // The first set is what the game says is worn, never the saved copy of it.
    expect(rated.sets.map((set) => set.name)).toEqual([WEARING, 'Best at the pit']);
    expect(rated.sets[0]?.gear).toEqual({ head: 10 });
    expect(rated).toMatchObject({ active: 1, lair: '2-5-5', self: true });
    // Picking its own saved character is still the character on the tab.
    expect(ratedOf('me', self(), 'Festus', saved(own), WEARING).self).toBe(true);
    expect(othersOf(saved(own, savedCharacter()), 'Festus').map((one) => one.id)).toEqual(['c1']);
  });

  it('rates a saved character as saved', () => {
    const other = savedCharacter();
    const rated = ratedOf('c1', self(), 'Festus', saved(other), WEARING);
    expect(rated).toMatchObject({ self: false, name: 'Cretin', record: other });
    // An id nobody has is the character on the tab.
    expect(ratedOf('gone', self(), 'Festus', saved(other), WEARING).self).toBe(true);
  });

  it('asks main about the rated character and the mates it hunts with, a blank one left out', () => {
    const mate = savedCharacter({
      id: 'c2',
      name: 'Rayzor',
      sets: [{ name: 'A', gear: { head: 11 } }]
    });
    const blank = blankCharacter(data(), 'c3', 'New character', WEARING);
    const lead = savedCharacter({ party: ['c2', 'c3', 'gone'] });
    const all = saved(lead, mate, blank);
    const members = membersOf(ratedOf('c1', null, null, all, WEARING), all, { head: 10 });
    expect(members?.map((one) => [one.name, one.gear])).toEqual([
      ['Cretin', { head: 10 }],
      ['Rayzor', { head: 11 }]
    ]);
    // A blank sheet is rated for nobody.
    expect(membersOf(ratedOf('c3', null, null, all, WEARING), all, {})).toBeNull();
  });
});

describe('the saved characters, changed', () => {
  it('adds a character under an id nobody has', () => {
    const one = saved(savedCharacter({ id: 'c1' }));
    const id = freshId(one, 1);
    expect(id).not.toBe('c1');
    const two = withCharacter(one, savedCharacter({ id, name: 'Soul' }));
    expect(two.chars.map((c) => c.name)).toEqual(['Cretin', 'Soul']);
    expect(freshId(two, 1)).not.toBe(id);
    expect(withCharacter(two, savedCharacter({ id, name: 'Yang' })).chars[1]?.name).toBe('Yang');
  });

  it('writes a blank character main will read back', () => {
    const blank = blankCharacter(data(), 'c9', 'New character', WEARING);
    expect(blank).toMatchObject({ guessed: true, active: 0 });
    expect(asHuntSaved({ ...saved(blank), savedAt: 1 })?.chars).toHaveLength(1);
  });

  it('takes a deleted character out of every party', () => {
    const all = withParty(
      saved(savedCharacter({ id: 'a' }), savedCharacter({ id: 'b' })),
      'a',
      'b',
      true
    );
    expect(all.chars.map((c) => c.party)).toEqual([['b'], ['a']]);
    expect(withoutCharacter(all, 'b').chars).toMatchObject([{ id: 'a', party: [] }]);
    expect(withParty(all, 'a', 'b', false).chars.map((c) => c.party)).toEqual([[], []]);
  });

  it('keeps a gear set by name, and gives up the last one at six', () => {
    let record = savedCharacter();
    for (let n = 2; n <= HUNT_SAVED_LIMITS.sets; n += 1) record = withSet(record, `Set ${n}`, {});
    expect(record.sets).toHaveLength(HUNT_SAVED_LIMITS.sets);
    expect(record.active).toBe(HUNT_SAVED_LIMITS.sets - 1);
    const again = withSet(record, 'Set 3', { head: 11 });
    expect(again.sets).toHaveLength(HUNT_SAVED_LIMITS.sets);
    expect(again.active).toBe(2);
    expect(activeGear({ ...again, record: again, self: false })).toEqual({ head: 11 });
    const full = withSet(record, 'Best at the pit', {});
    expect(full.sets).toHaveLength(HUNT_SAVED_LIMITS.sets);
    expect(full.sets.at(-1)?.name).toBe('Best at the pit');
    expect(full.sets.map((set) => set.name)).not.toContain(`Set ${HUNT_SAVED_LIMITS.sets}`);
  });

  it('never deletes the first set, and edits one in place', () => {
    const record = withSet(savedCharacter(), 'Set 2', { head: 10 });
    expect(withoutSet(record, 0)).toBe(record);
    expect(withoutSet(record, 1).sets).toHaveLength(1);
    expect(withSetAt(record, 1, (set) => ({ ...set, gear: {} })).sets[1]?.gear).toEqual({});
  });

  it('keeps nothing for the tab character before its sheet is read, and its game sheet after', () => {
    const unread = ratedOf(SELF_ID, null, 'Festus', NO_HUNT_SAVED, WEARING);
    expect(recordFor(unread, 'new')).toBeNull();
    const read = ratedOf(SELF_ID, self(), 'Festus', NO_HUNT_SAVED, WEARING);
    expect(recordFor(read, 'new')).toMatchObject({
      id: 'new',
      name: 'Festus',
      char: { level: 20 },
      sets: [{ name: WEARING, gear: { head: 10 } }]
    });
  });
});
