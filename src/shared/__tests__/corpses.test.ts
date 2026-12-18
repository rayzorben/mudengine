import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type Room } from '../character';
import {
  corpseRooms,
  corpsesAfterTaking,
  corpsesLeft,
  corpsesText,
  isCorpse,
  withCorpse,
  withCorpsesLeft
} from '../corpses';

/*
 * The user, 2026-12-18: a gravestone goes when one of the items died with is
 * taken in its room, or 24 hours after the first move out of the room the
 * character woke in.
 */

const room = (number: number | null, map: number | null = 1): Room => ({
  ...EMPTY_CHARACTER.room,
  map,
  number,
  name: `Room ${number}`
});

const DAY = 24;

describe('withCorpse', () => {
  it('adds one per death, and a second death in a room replaces the first there', () => {
    const two = withCorpse(withCorpse([], room(5), null, 10), room(6), ['torch'], 20);
    expect(corpseRooms(two)).toEqual(['1/5', '1/6']);
    expect(withCorpse(two, room(5), [], 30)).toEqual([
      { map: 1, room: 6, name: 'Room 6', at: 20, gear: ['torch'], wokeIn: null, movedAt: null },
      { map: 1, room: 5, name: 'Room 5', at: 30, gear: [], wokeIn: null, movedAt: null }
    ]);
  });

  it('keeps nothing for a room the client could not place', () => {
    const none = withCorpse([], room(5), null, 10);
    expect(none).toHaveLength(1);
    expect(withCorpse([], room(null), null, 10)).toEqual([]);
    expect(withCorpse([], room(5, null), null, 10)).toEqual([]);
  });
});

describe('corpsesLeft', () => {
  const held = withCorpse([], room(5), ['torch'], 10);
  // Woken in room 1, the Halls of the Dead.
  const woke = corpsesLeft(held, room(1), 15, DAY);

  it('keeps the corpse, clock unstarted, in its own room and the room woken in', () => {
    expect(corpsesLeft(held, room(5), 12, DAY)).toBe(held);
    expect(woke).toEqual([{ ...held[0], wokeIn: '1/1' }]);
    expect(corpsesLeft(woke, room(1), 18, DAY)).toBe(woke);
    expect(corpsesLeft(woke, room(5), 18, DAY)).toBe(woke);
  });

  it('starts the clock once the character is seen outside the room it woke in, and only once', () => {
    const started = corpsesLeft(woke, room(2), 20, DAY);
    expect(started[0]?.movedAt).toBe(20);
    expect(corpsesLeft(started, room(3), 30, DAY)).toBe(started);
  });

  it('starts nothing in a room the state only guesses at', () => {
    expect(corpsesLeft(held, { ...room(1), ambiguous: 4 }, 15, DAY)).toBe(held);
    expect(corpsesLeft(woke, { ...room(2), resolvedBy: 'remembered' }, 20, DAY)).toBe(woke);
    expect(corpsesLeft(woke, { ...room(2), resolvedBy: 'dead-reckoning' }, 20, DAY)).toBe(woke);
    expect(corpsesLeft(woke, room(null), 20, DAY)).toBe(woke);
  });

  it('drops a corpse once its clock has run, and keeps one whose clock has not started', () => {
    const started = corpsesLeft(woke, room(2), 20, DAY);
    expect(corpsesLeft(started, room(2), 20 + DAY - 1, DAY)).toBe(started);
    expect(corpsesLeft(started, room(2), 20 + DAY, DAY)).toEqual([]);
    expect(corpsesLeft(woke, room(1), 10 + 10 * DAY, DAY)).toBe(woke);
  });

  it('is the same state where nothing moved', () => {
    const state = { corpses: woke, room: room(1) };
    expect(withCorpsesLeft(state, 20, DAY)).toBe(state);
    expect(withCorpsesLeft({ ...state, room: room(2) }, 20, DAY).corpses).toEqual([
      { ...woke[0], movedAt: 20 }
    ]);
  });
});

describe('corpsesAfterTaking', () => {
  const held = withCorpse(withCorpse([], room(5), ['padded helm', 'torch'], 10), room(6), null, 20);

  it('drops the corpse when an item it held is taken in its room', () => {
    expect(corpseRooms(corpsesAfterTaking(held, room(5), 'torch'))).toEqual(['1/6']);
  });

  it('keeps it for another item, or the same item taken elsewhere', () => {
    expect(corpsesAfterTaking(held, room(5), 'rope')).toBe(held);
    expect(corpsesAfterTaking(held, room(7), 'torch')).toBe(held);
  });

  it('keeps it where the room is a guess', () => {
    expect(corpsesAfterTaking(held, { ...room(5), ambiguous: 2 }, 'torch')).toBe(held);
    expect(corpsesAfterTaking(held, { ...room(5), resolvedBy: 'remembered' }, 'torch')).toBe(held);
  });

  it('keeps a corpse whose pack was never listed, for its hours to take off', () => {
    expect(corpsesAfterTaking(held, room(6), 'rope')).toBe(held);
  });
});

describe('corpsesText', () => {
  it('writes each room, and when its hours started', () => {
    expect(corpsesText([])).toBe('none');
    const started = corpsesLeft(
      corpsesLeft(withCorpse([], room(5), null, 0), room(1), 0, DAY),
      room(2),
      0,
      DAY
    );
    expect(corpsesText([...started, ...withCorpse([], room(6), null, 0)])).toBe(
      '1/5 from 1970-01-01T00:00:00.000Z 1/6'
    );
  });
});

describe('isCorpse', () => {
  it('reads a kept corpse and refuses one with no room or no hours', () => {
    expect(
      isCorpse({ map: 1, room: 5, name: null, at: 10, gear: null, wokeIn: null, movedAt: null })
    ).toBe(true);
    expect(
      isCorpse({ map: 1, room: 5, name: null, at: 10, gear: ['torch'], wokeIn: null, movedAt: 20 })
    ).toBe(true);
    expect(
      isCorpse({ map: 1, room: null, name: null, at: 10, gear: null, wokeIn: null, movedAt: null })
    ).toBe(false);
    expect(
      isCorpse({ map: 1, room: 5, name: 3, at: 10, gear: null, wokeIn: null, movedAt: null })
    ).toBe(false);
    expect(isCorpse({ map: 1, room: 5, name: null, at: 10 })).toBe(false);
  });
});
