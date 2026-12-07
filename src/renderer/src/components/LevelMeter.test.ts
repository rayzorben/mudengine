import { describe, expect, it } from 'vitest';

import { levelPercent, type LevelReading } from './LevelMeter';

const reading = (into: number, span: number): LevelReading => ({
  next: 28,
  into,
  span,
  over: Math.max(0, into - span),
  made: 0
});

describe('levelPercent', () => {
  // Wire, 2026-12-07: level 27 with `Exp needed for next level: 19517` read
  // 100% on the meter. The span here is a stand-in of the same size; any
  // span past 3.9 million rounds 19,517 short up to 100.
  it('reads 99 while any experience is still needed', () => {
    const span = 20_000_000;
    expect(levelPercent(reading(span - 19_517, span))).toBe(99);
    expect(levelPercent(reading(span - 1, span))).toBe(99);
  });

  it('reads an exact percent as itself', () => {
    expect(levelPercent(reading(29, 100))).toBe(29);
    expect(levelPercent(reading(57, 100))).toBe(57);
  });

  it('reads 100 once the level is earned, and past it while it is banked', () => {
    expect(levelPercent(reading(1000, 1000))).toBe(100);
    expect(levelPercent(reading(1500, 1000))).toBe(150);
  });
});
