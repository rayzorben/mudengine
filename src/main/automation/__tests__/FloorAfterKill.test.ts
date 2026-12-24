import { describe, expect, it } from 'vitest';

import type { Intent } from '../CommandQueue';
import { FloorAfterKill } from '../FloorAfterKill';
import type { RereadClaim } from '../../../shared/commands';

/*
 * After a kill auto-combat looks at the room on `*Combat Off*`, and the loot
 * read asked on the experience line went out behind it: two Enters a kill, the
 * step out waiting for both. 402 ms on Omniverse, 2,618 pairs in 10.3 hours
 * (Yang, 2026-12-24).
 */
function rig() {
  const queued: Intent[] = [];
  const claims = { lastReread: null as RereadClaim | null };
  const reread = () => {
    const claim = { open: true, owed: () => claim.open };
    claims.lastReread = claim;
    return claim;
  };
  const floor = new FloorAfterKill(
    { enqueue: (intent) => (queued.push(intent), true) },
    claims,
    () => 0
  );
  /** The read's turn comes: as `CommandQueue.drain`, asked first and sent only where still wanted. */
  const turn = (): boolean => {
    const intent = queued.shift()!;
    if (intent.stillWanted?.() === false) return false;
    reread();
    intent.onSent?.();
    return true;
  };
  return { floor, reread, turn };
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
