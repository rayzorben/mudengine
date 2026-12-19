import { describe, expect, it } from 'vitest';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { MonstersFollowing } from '../MonstersFollowing';

const SETTLE = DEFAULT_INTERNAL.tuning.walk.followSettleMs;

/** In the game, in arrival `arrival`, a fight running or not. */
function room(arrival: number, fighting = false): CharacterState {
  const state = structuredClone(EMPTY_CHARACTER);
  return { ...state, phase: 'in-game', room: { ...state.room, arrival }, inCombat: fighting };
}

describe('monsters following the character in (Cretin, 2026-12-19)', () => {
  it('expects them for the settle after leaving a room where they swung', () => {
    const notices: string[] = [];
    const following = new MonstersFollowing(
      (state) => state.room.arrival === 1,
      (m) => notices.push(m)
    );
    following.note(room(1), 0);
    expect(following.expected(room(2), 10)).toBe(true);
    expect(following.expected(room(2), 20)).toBe(true);
    // Recorded once a room.
    expect(notices).toHaveLength(1);
    // Past the window the listing is the room.
    expect(following.expected(room(2), 10 + SETTLE + 1)).toBe(false);
  });

  it('expects them after walking out of a fight', () => {
    const following = new MonstersFollowing(() => false);
    following.note(room(1, true), 0);
    expect(following.expected(room(2), 10)).toBe(true);
  });

  // The positive control: the same arrival from a room where nothing was after the character.
  it('expects nothing after a room where nothing swung and no fight ran', () => {
    const following = new MonstersFollowing(() => false);
    following.note(room(1), 0);
    expect(following.expected(room(2), 10)).toBe(false);
  });

  it('forgets the room behind on a new connection', () => {
    const following = new MonstersFollowing(() => true);
    following.note(room(1), 0);
    following.reset();
    expect(following.expected(room(2), 10)).toBe(false);
  });
});
