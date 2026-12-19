import { describe, expect, it, vi } from 'vitest';

import { KeptWhileSame } from '../keptWhileSame';
import type { LairRunner } from '../../world/runRisk';

describe('a value kept while what it reads holds', () => {
  const state = { name: 'Festus' };
  const pricer = (): LairRunner => () => null;

  it('is made once for the same values', () => {
    const kept = new KeptWhileSame<LairRunner>();
    const make = vi.fn(pricer);
    const first = kept.under([state, true, 'book|3'], make);
    expect(kept.under([state, true, 'book|3'], make)).toBe(first);
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('is made again when one of them is another object or another value', () => {
    const kept = new KeptWhileSame<LairRunner>();
    const make = vi.fn(pricer);
    const first = kept.under([state, true, 'book|3'], make);
    // An object equal in every field is still another object: something it holds may have moved.
    expect(kept.under([{ ...state }, true, 'book|3'], make)).not.toBe(first);
    expect(kept.under([{ ...state }, true, 'book|4'], make)).not.toBe(first);
    expect(make).toHaveBeenCalledTimes(3);
  });

  it('is made again when there are more values or fewer', () => {
    const kept = new KeptWhileSame<LairRunner>();
    const make = vi.fn(pricer);
    kept.under([state], make);
    kept.under([state, undefined], make);
    expect(make).toHaveBeenCalledTimes(2);
  });
});
