import { describe, expect, it } from 'vitest';

import { sameTraveller, TravellerKept, type WeakHold } from '../travellerKept';

describe('travellers equal in value', () => {
  const danger = (): number => 0;

  it('are the same whatever object each route built', () => {
    const one = {
      level: 20,
      keys: [3, 4],
      opened: new Set(['1/2 n']),
      counters: { sums: { 204: 1 }, complete: true },
      danger
    };
    expect(sameTraveller(one, { ...one, keys: [3, 4], opened: new Set(['1/2 n']) })).toBe(true);
    expect(sameTraveller(one, { ...one, shunned: undefined })).toBe(true);
    expect(sameTraveller({ ...one, shunned: undefined }, one)).toBe(true);
  });

  it('differ by a level, a key, an opened way, a counter or a fresh closure', () => {
    const one = { level: 20, keys: [3], opened: new Set(['1/2 n']), danger };
    expect(sameTraveller(one, { ...one, level: 21 })).toBe(false);
    expect(sameTraveller(one, { ...one, keys: [3, 4] })).toBe(false);
    expect(sameTraveller(one, { ...one, opened: new Set(['1/3 s']) })).toBe(false);
    expect(sameTraveller(one, { ...one, danger: () => 0 })).toBe(false);
    expect(sameTraveller(one, { ...one, shunned: new Set(['1/1']) })).toBe(false);
    expect(
      sameTraveller({ counters: { sums: { 204: 1 } } }, { counters: { sums: { 204: 2 } } })
    ).toBe(false);
  });
});

describe('answers kept per traveller', () => {
  it('keeps the newest few and hands back the one asked for', () => {
    const kept = new TravellerKept<string, { level: number }, string>(
      () => 2,
      () => 0
    );
    kept.set('a', { level: 1 }, 'one');
    kept.set('a', { level: 2 }, 'two');
    expect(kept.get('a', { level: 1 })).toBe('one');
    kept.set('b', { level: 1 }, 'three');
    // `level: 2` was the oldest once `level: 1` was asked again.
    expect(kept.get('a', { level: 2 })).toBeUndefined();
    expect(kept.get('a', { level: 1 })).toBe('one');
    expect(kept.get('b', { level: 1 })).toBe('three');
  });

  it('drops every answer when the tuning behind them is replaced', () => {
    let generation = {};
    const kept = new TravellerKept<string, { level: number }, string>(
      () => 4,
      () => generation
    );
    kept.set('a', { level: 1 }, 'one');
    expect(kept.get('a', { level: 1 })).toBe('one');
    generation = {};
    expect(kept.get('a', { level: 1 })).toBeUndefined();
  });

  it('keeps the collections as they were, not as the caller goes on filling them', () => {
    const kept = new TravellerKept<string, { refused: Set<string> }, string>(
      () => 4,
      () => 0
    );
    const refused = new Set(['1/1 n']);
    kept.set('a', { refused }, 'one');
    refused.add('1/2 s');
    expect(kept.get('a', { refused })).toBeUndefined();
    expect(kept.get('a', { refused: new Set(['1/1 n']) })).toBe('one');
  });

  describe('a traveller that prices with functions', () => {
    type Pricing = { level: number; runDeath?: () => number };
    /** Holds as `WeakRef` does, until the test says the collector took everything held so far. */
    const collectable = (): { hold: (held: object) => WeakHold; collect(): void } => {
      const gone = new Set<object>();
      const made: object[] = [];
      return {
        hold: (held) => {
          made.push(held);
          return { deref: () => (gone.has(held) ? undefined : held) };
        },
        collect: () => made.forEach((held) => gone.add(held))
      };
    };

    it('is answered by the same functions, held weakly', () => {
      const kept = new TravellerKept<string, Pricing, string>(
        () => 4,
        () => 0
      );
      const runDeath = (): number => 0;
      kept.set('a', { level: 1, runDeath }, 'one');
      expect(kept.get('a', { level: 1, runDeath })).toBe('one');
      expect(kept.get('a', { level: 1, runDeath: () => 0 })).toBeUndefined();
    });

    it('is answered by nobody once a function it priced with is gone', () => {
      const { hold, collect } = collectable();
      const kept = new TravellerKept<string, Pricing, string>(
        () => 4,
        () => 0,
        hold
      );
      const runDeath = (): number => 0;
      kept.set('a', { level: 1, runDeath }, 'one');
      expect(kept.get('a', { level: 1, runDeath })).toBe('one');
      collect();
      expect(kept.get('a', { level: 1, runDeath })).toBeUndefined();
      // Nor by a traveller with no such function: gone is not absent.
      expect(kept.get('a', { level: 1 })).toBeUndefined();
    });

    it('gives its place up before an older answer that can still be asked for', () => {
      const { hold, collect } = collectable();
      const kept = new TravellerKept<string, Pricing, string>(
        () => 2,
        () => 0,
        hold
      );
      kept.set('a', { level: 1 }, 'plain');
      kept.set('a', { level: 2, runDeath: () => 0 }, 'priced');
      collect();
      kept.set('a', { level: 3 }, 'next');
      // Two are kept: the newest and the plain one, though the priced one was newer.
      expect(kept.get('a', { level: 3 })).toBe('next');
      expect(kept.get('a', { level: 1 })).toBe('plain');
    });
  });
});
