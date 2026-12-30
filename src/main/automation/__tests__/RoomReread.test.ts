import { describe, expect, it } from 'vitest';

import type { Intent } from '../CommandQueue';
import { RoomReread } from '../RoomReread';
import type { RereadClaim } from '../../../shared/commands';

/*
 * After a kill auto-combat looks at the room on `*Combat Off*`, and the loot
 * read asked on the experience line went out behind it: two Enters a kill, the
 * step out waiting for both. 402 ms on Omniverse, 2,618 pairs in 10.3 hours
 * (Yang, 2026-12-24).
 */
function rig() {
  const queued: Intent[] = [];
  let now = 0;
  const claims = { lastReread: null as RereadClaim | null };
  const reread = () => {
    const claim = {
      open: true,
      shown: true,
      owed: () => claim.open,
      answered: () => !claim.open && claim.shown
    };
    claims.lastReread = claim;
    return claim;
  };
  const floor = new RoomReread(
    { enqueue: (intent) => (queued.push(intent), true), queued: (match) => queued.some(match) },
    claims,
    undefined,
    () => now
  );
  /** The read's turn comes: as `CommandQueue.drain`, asked first and sent only where still wanted. */
  const turn = (): boolean => {
    const intent = queued.shift()!;
    if (intent.stillWanted?.() === false) return false;
    reread();
    intent.onSent?.();
    return true;
  };
  return { floor, reread, turn, wait: (ms: number) => (now += ms), drop: () => queued.splice(0) };
}

describe('the room read after a kill', () => {
  it('is not sent where a look went out after the kill, and waits on that look', () => {
    const { floor, reread, turn } = rig();
    floor.ask('a kill');
    const look = reread();
    expect(turn()).toBe(false);
    expect(floor.inFlight).toBe(true);
    look.open = false;
    expect(floor.inFlight).toBe(false);
  });

  it('says whether the read was answered, or lapsed unanswered or unsent', () => {
    const answered = rig();
    expect(answered.floor.state).toBe('lapsed');
    answered.floor.ask('a refusal');
    expect(answered.floor.state).toBe('waiting');
    const look = answered.reread();
    answered.turn();
    expect(answered.floor.state).toBe('waiting');
    look.open = false;
    expect(answered.floor.state).toBe('answered');
    // Written off with no room: nothing was shown.
    look.shown = false;
    expect(answered.floor.state).toBe('lapsed');

    const silent = rig();
    silent.floor.ask('a refusal');
    // Still queued behind a half-typed line, however long: not lapsed.
    silent.wait(60_000);
    expect(silent.floor.state).toBe('waiting');
    silent.drop();
    expect(silent.floor.state).toBe('lapsed');
  });

  it('is sent where the last look was before the kill', () => {
    const { floor, reread, turn } = rig();
    reread();
    floor.ask('a kill');
    expect(turn()).toBe(true);
    expect(floor.inFlight).toBe(true);
  });

  it('is sent for a second kill the look came before', () => {
    const { floor, reread, turn } = rig();
    floor.ask('a kill');
    reread();
    floor.ask('another kill');
    expect(turn()).toBe(true);
  });
});
