import { describe, expect, it } from 'vitest';

import { clockText } from '@shared/clockText';
import { regenClockText, residentClockText } from '../clockText';

describe('a clock as text', () => {
  it('keeps the reading each length had', () => {
    expect(clockText(45)).toBe('45s');
    expect(clockText(90)).toBe('1m 30s');
    expect(clockText(120)).toBe('2m');
    expect(clockText(8 * 3600)).toBe('8h');
    expect(clockText(5 * 3600 + 17 * 60)).toBe('5h 17m');
  });

  // A countdown hands over fractions: a part must not round up to a whole of the unit above.
  it('never states sixty of a part', () => {
    expect(clockText(17_999.9)).toBe('5h');
    expect(clockText(17_970)).toBe('5h');
    expect(clockText(59.6)).toBe('1m');
    expect(clockText(119.7)).toBe('2m');
    expect(clockText(3599.8)).toBe('1h');
  });
});

// Format 74: a resident's clock is its own reading, never the lair slot's `regenHours`.
describe('a monster’s clocks as text', () => {
  it('reads the resident clock apart from the regen time', () => {
    const dummy = { residentHours: 24 };
    expect(regenClockText({ ...dummy, regenHours: undefined })).toBeNull();
    expect(residentClockText(dummy)).toBe(regenClockText({ regenHours: 24 }));
    expect(residentClockText({})).toBeNull();
  });
});
