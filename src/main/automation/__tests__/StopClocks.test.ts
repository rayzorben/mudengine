import { describe, expect, it } from 'vitest';
import type { Loop } from '../../../shared/loops';
import { tuning } from '../../app/tuning';
import { StopClocks } from '../StopClocks';

const reef = (byRefill: boolean): Loop => ({
  name: 'Reef',
  ...(byRefill ? { byRefill: true } : {}),
  stops: [
    { room: 'A', every: 150 },
    { room: 'B', every: 150 }
  ]
});
const B = { room: 'B', every: 150 };

describe('StopClocks.leaving', () => {
  it('starts the clock of a stop cleared during the visit', () => {
    const cleared = new Map<string, number>();
    expect(
      new StopClocks().leaving(reef(false), B, { saw: true, clear: true }, cleared, 5_000)
    ).toBeNull();
    expect(cleared.get('B')).toBe(5_000);
  });

  /* Soul's Sandbar and tasloi rooms (2026-12-21): a boss room keeps its lair. */
  it('looks again at half the clock at a boss room left with its lair in it, never before a kill', () => {
    const boss: Loop = { name: 'Bosses', arriveAfter: 120, stops: [{ room: 'C', every: 10_800 }] };
    const C = { room: 'C', every: 10_800 };
    const now = 20_000_000;
    const cleared = new Map<string, number>();
    expect(new StopClocks().leaving(boss, C, { saw: true, clear: false }, cleared, now)).toEqual({
      kind: 'boss',
      due: now + 5_400_000
    });
    expect(cleared.get('C')! + 10_800_000).toBe(now + 5_400_000);
    // The kill read on leaving stands: it is later than the recheck.
    const killed = new Map([['C', now - 60_000]]);
    expect(new StopClocks().leaving(boss, C, { saw: true, clear: false }, killed, now)).toBeNull();
    expect(killed.get('C')).toBe(now - 60_000);
    // Positive control: an ordinary loop starts nothing for a room left with a monster in it.
    const plain = new Map<string, number>();
    new StopClocks().leaving(
      { ...boss, arriveAfter: undefined },
      C,
      { saw: true, clear: false },
      plain,
      now
    );
    expect(plain.has('C')).toBe(false);
  });

  it('looks again soon at a refill stop found empty once its clock is up', () => {
    const cleared = new Map([['B', 0]]);
    expect(
      new StopClocks().leaving(reef(true), B, { saw: false, clear: true }, cleared, 154_000)
    ).toEqual({ kind: 'refill' });
    const again = tuning().loop.refillRecheckSeconds * 1000;
    expect(cleared.get('B')! + 150_000).toBe(154_000 + again);
    const never = new Map<string, number>();
    expect(
      new StopClocks().leaving(reef(true), B, { saw: false, clear: true }, never, 1_000)
    ).toEqual({ kind: 'refill' });
    expect(never.get('B')! + 150_000).toBe(1_000 + again);
  });

  it('keeps a refill stop clock that is not yet up, and any clock on an ordinary loop', () => {
    const early = new Map([['B', 100_000]]);
    expect(
      new StopClocks().leaving(reef(true), B, { saw: false, clear: true }, early, 200_000)
    ).toBeNull();
    expect(early.get('B')).toBe(100_000);
    const plain = new Map([['B', 0]]);
    expect(
      new StopClocks().leaving(reef(false), B, { saw: false, clear: true }, plain, 200_000)
    ).toBeNull();
    expect(plain.get('B')).toBe(0);
  });
});

describe('StopClocks.onLine', () => {
  it('starts the clock of a refill stop cleared on a leg when the lap walks out of it', () => {
    const clocks = new StopClocks();
    const cleared = new Map<string, number>();
    expect(clocks.onLine(reef(true), 1, true, cleared, 1_000)).toBeNull();
    expect(clocks.onLine(reef(true), 1, false, cleared, 2_000)).toBeNull();
    expect(clocks.onLine(reef(true), -1, false, cleared, 3_000)?.room).toBe('B');
    expect(cleared.get('B')).toBe(3_000);
  });

  it('starts nothing for a room empty throughout, left in a fight, or on an ordinary loop', () => {
    const cleared = new Map<string, number>();
    const clocks = new StopClocks();
    clocks.onLine(reef(true), 0, false, cleared, 1_000);
    clocks.onLine(reef(true), 1, true, cleared, 2_000);
    expect(clocks.onLine(reef(true), -1, true, cleared, 3_000)).toBeNull();
    const plain = new StopClocks();
    plain.onLine(reef(false), 1, true, cleared, 1_000);
    plain.onLine(reef(false), 1, false, cleared, 2_000);
    expect(plain.onLine(reef(false), -1, false, cleared, 3_000)).toBeNull();
    expect(cleared.size).toBe(0);
  });
});
