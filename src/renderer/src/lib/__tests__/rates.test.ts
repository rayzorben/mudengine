import { describe, expect, it } from 'vitest';

import { brief } from '../rates';

describe('brief', () => {
  it('writes a rate in at most four characters', () => {
    expect(
      [
        0, 850, 999, 2_400, 2_000, 9_960, 24_300, 625_400, 999_400, 999_600, 1_312_000, 12_600_000
      ].map(brief)
    ).toEqual(['0', '850', '999', '2.4k', '2k', '10k', '24k', '625k', '999k', '1m', '1.3m', '13m']);
  });

  it('keeps a loss negative', () => {
    expect(brief(-2_400)).toBe('-2.4k');
  });
});
