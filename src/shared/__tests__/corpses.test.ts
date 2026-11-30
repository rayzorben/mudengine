import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type Room } from '../character';
import { corpseRooms, corpsesLeft, isCorpse, withCorpse, withCorpsesLeft } from '../corpses';

/* The user, 2026-11-30: every death marked, each taken off by walking into its room. */

const room = (number: number | null, map: number | null = 1): Room => ({
  ...EMPTY_CHARACTER.room,
  map,
  number,
  name: `Room ${number}`
});

describe('withCorpse', () => {
  it('adds one per death, and a second death in a room replaces the first there', () => {
    const two = withCorpse(withCorpse([], room(5), 10), room(6), 20);
    expect(corpseRooms(two)).toEqual(['1/5', '1/6']);
    expect(withCorpse(two, room(5), 30)).toEqual([
      { map: 1, room: 6, name: 'Room 6', at: 20 },
      { map: 1, room: 5, name: 'Room 5', at: 30 }
    ]);
  });

  it('keeps nothing for a room the client could not place', () => {
    const none = withCorpse([], room(5), 10);
    expect(none).toHaveLength(1);
    expect(withCorpse([], room(null), 10)).toEqual([]);
    expect(withCorpse([], room(5, null), 10)).toEqual([]);
  });
});

describe('corpsesLeft', () => {
  const held = withCorpse(withCorpse([], room(5), 10), room(6), 20);

  it('drops the corpse in the room walked into, and only that one', () => {
    expect(corpseRooms(corpsesLeft(held, room(1), room(5)))).toEqual(['1/6']);
  });

  it('keeps the corpse where the room walked into is a guess', () => {
    expect(corpsesLeft(held, room(1), room(5))).toHaveLength(1);
    expect(corpsesLeft(held, room(1), { ...room(5), ambiguous: 4 })).toBe(held);
    expect(corpsesLeft(held, room(1), { ...room(5), resolvedBy: 'dead-reckoning' })).toBe(held);
    expect(corpsesLeft(held, room(1), { ...room(5), resolvedBy: 'remembered' })).toBe(held);
  });

  it('is the same list where the room did not change or holds no corpse', () => {
    expect(corpsesLeft(held, room(5), room(5))).toBe(held);
    expect(corpsesLeft(held, room(1), room(2))).toBe(held);
  });

  it('is the same state where nothing went', () => {
    const state = { corpses: held, room: room(2) };
    expect(withCorpsesLeft(state, room(1))).toBe(state);
    expect(withCorpsesLeft({ ...state, room: room(6) }, room(1)).corpses).toHaveLength(1);
  });
});

describe('isCorpse', () => {
  it('reads a kept corpse and refuses one with no room', () => {
    expect(isCorpse({ map: 1, room: 5, name: null, at: 10 })).toBe(true);
    expect(isCorpse({ map: 1, room: null, name: null, at: 10 })).toBe(false);
    expect(isCorpse({ map: 1, room: 5, name: 3, at: 10 })).toBe(false);
  });
});
