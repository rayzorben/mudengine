import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DeathLook } from '../DeathLook';
import { tuning } from '../../app/tuning';
import type { Block } from '../../../shared/blocks';
import type { RoomOccupant } from '../../../shared/character';

const block = (type: string): Block =>
  ({ type, seq: 1, at: 0, domain: 'room', groups: {} }) as unknown as Block;

describe('DeathLook', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('owes the answer from the ask until a room display’s exits line', () => {
    const look = new DeathLook();
    expect(look.owed).toBe(false);
    look.asked();
    // A room display before the Enter has gone answers something else.
    look.heard(block('room-exits'));
    expect(look.owed).toBe(true);
    look.sent([]);
    look.heard(block('room-also-here'));
    expect(look.owed).toBe(true);
    look.heard(block('room-exits'));
    expect(look.owed).toBe(false);
  });

  it('owes nothing for a look that will not go', () => {
    const look = new DeathLook();
    look.asked();
    look.dropped();
    expect(look.owed).toBe(false);
  });

  it('stops waiting at the round command’s expiry', () => {
    const look = new DeathLook();
    look.asked();
    vi.advanceTimersByTime(tuning().combat.roundCommandExpiryMs - 1);
    expect(look.owed).toBe(true);
    vi.advanceTimersByTime(1);
    expect(look.owed).toBe(false);
  });

  it('takes one look a listing', () => {
    const look = new DeathLook();
    const listed: RoomOccupant[] = [];
    expect(look.wanted(listed)).toBe(true);
    look.sent(listed);
    expect(look.wanted(listed)).toBe(false);
    expect(look.wanted([])).toBe(true);
  });
});
