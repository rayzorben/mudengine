import { describe, expect, it } from 'vitest';

import { tracePath, withSample } from '../vitalTrace';

const MINUTE = 60_000;

describe('withSample', () => {
  it('adds a sample only when the share moves', () => {
    const one = withSample([], 1_000, 1, MINUTE);
    expect(withSample(one, 2_000, 1, MINUTE)).toBe(one);
    expect(withSample(one, 2_000, 0.8, MINUTE)).toEqual([
      { at: 1_000, share: 1 },
      { at: 2_000, share: 0.8 }
    ]);
  });

  it('keeps the newest sample from before the window, so the line starts at its left edge', () => {
    const held = [
      { at: 0, share: 1 },
      { at: 10_000, share: 0.9 },
      { at: 50_000, share: 0.7 }
    ];
    expect(withSample(held, 75_000, 0.5, MINUTE)).toEqual([
      { at: 10_000, share: 0.9 },
      { at: 50_000, share: 0.7 },
      { at: 75_000, share: 0.5 }
    ]);
  });

  it('marks health turning unknown, and starts with nothing until it is known', () => {
    expect(withSample([], 1_000, null, MINUTE)).toEqual([]);
    const one = withSample([], 1_000, 0.6, MINUTE);
    expect(withSample(one, 2_000, null, MINUTE)).toEqual([
      { at: 1_000, share: 0.6 },
      { at: 2_000, share: null }
    ]);
  });

  it('keeps the last sample when every one has aged out', () => {
    const held = [
      { at: 0, share: 1 },
      { at: 1_000, share: 0.9 }
    ];
    expect(withSample(held, 200_000, 0.9, MINUTE)).toEqual([{ at: 1_000, share: 0.9 }]);
  });
});

describe('tracePath', () => {
  it('draws nothing before health is read', () => {
    expect(tracePath([], 0, MINUTE, 300, 30)).toBeNull();
  });

  it('draws steps from the window edge to now, full health at the top', () => {
    const path = tracePath(
      [
        { at: 0, share: 1 },
        { at: 30_000, share: 0.5 }
      ],
      60_000,
      MINUTE,
      300,
      30
    );
    expect(path).toBe('M0 0 H150 V15 H300');
  });

  it('leaves a gap while health is unknown', () => {
    const path = tracePath(
      [
        { at: 0, share: 1 },
        { at: 20_000, share: null },
        { at: 40_000, share: 0.5 }
      ],
      60_000,
      MINUTE,
      300,
      30
    );
    expect(path).toBe('M0 0 H100 M200 15 H300');
  });
});
