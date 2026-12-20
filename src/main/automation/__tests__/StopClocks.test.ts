import { describe, expect, it } from 'vitest';
import type { Loop } from '../../../shared/loops';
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
    ).toBe(false);
    expect(cleared.get('B')).toBe(5_000);
  });

  it('starts a refill stop clock when it was due and empty, and says so', () => {
    const cleared = new Map([['B', 0]]);
    expect(
      new StopClocks().leaving(reef(true), B, { saw: false, clear: true }, cleared, 200_000)
    ).toBe(true);
    expect(cleared.get('B')).toBe(200_000);
  });

  it('keeps a refill stop clock while the room may still be coming back', () => {
    const cleared = new Map([['B', 0]]);
    // Due at 150 s; at 154 s the slot may not be back yet.
    expect(
      new StopClocks().leaving(reef(true), B, { saw: false, clear: true }, cleared, 154_000)
    ).toBe(false);
    expect(cleared.get('B')).toBe(0);
  });

  it('counts a refill stop taken from the end of the window, and one never cleared at once', () => {
    const cleared = new Map([['B', 0]]);
    expect(
      new StopClocks().leaving(reef(true), B, { saw: false, clear: true }, cleared, 180_000)
    ).toBe(true);
    const never = new Map<string, number>();
    expect(new StopClocks().leaving(reef(true), B, { saw: false, clear: true }, never, 1_000)).toBe(
      true
    );
    expect(never.get('B')).toBe(1_000);
  });

  it('keeps a refill stop clock that was not yet due, and any clock on an ordinary loop', () => {
    const early = new Map([['B', 100_000]]);
    expect(
      new StopClocks().leaving(reef(true), B, { saw: false, clear: true }, early, 200_000)
    ).toBe(false);
    expect(early.get('B')).toBe(100_000);
    const plain = new Map([['B', 0]]);
    expect(
      new StopClocks().leaving(reef(false), B, { saw: false, clear: true }, plain, 200_000)
    ).toBe(false);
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
