import { describe, expect, it } from 'vitest';

import { LairCosts } from '../LairCosts';
import type { LairPass } from '../../../shared/verdict';

/** A weighed pass, damage alone where the certainty is not what is under test. */
const pass = (damage: number, sure = true): LairPass => ({ damage, sure });

describe('what a lair costs, remembered per character', () => {
  it('weighs a room once under one fitness, null included', () => {
    let asked = 0;
    const costs = new LairCosts((room) => {
      asked += 1;
      return { pass: room === '1/1' ? pass(25) : null, statedLair: false };
    });
    expect(costs.at('L10', '1/1', undefined)).toEqual(pass(25));
    expect(costs.at('L10', '1/1', undefined)).toEqual(pass(25));
    expect(costs.at('L10', '1/2', undefined)).toBeNull();
    expect(costs.at('L10', '1/2', undefined)).toBeNull();
    expect(asked).toBe(2);
    expect(costs.size).toBe(2);
  });

  it('drops everything the moment the character changes', () => {
    let level = 10;
    const costs = new LairCosts(() => ({ pass: pass(100 / level), statedLair: true }));
    expect(costs.at(`L${level}`, '1/1', '(Max 2): 7,')).toEqual(pass(10));
    // A level gained: the same room is a different question.
    level = 20;
    expect(costs.at(`L${level}`, '1/1', '(Max 2): 7,')).toEqual(pass(5));
    expect(costs.size).toBe(1);
    // And back again is weighed again, not remembered from before.
    level = 10;
    expect(costs.at(`L${level}`, '1/1', '(Max 2): 7,')).toEqual(pass(10));
  });

  /* One route read weighed 6,190 rooms that were 782 lairs (Festus, 2026-12-15). */
  it('weighs a stated lair once for every room that states it', () => {
    const asked: string[] = [];
    const costs = new LairCosts((room) => {
      asked.push(room);
      return { pass: pass(40), statedLair: true };
    });
    expect(costs.at('L10', '1/1', '(Max 3): 224,')).toEqual(pass(40));
    expect(costs.at('L10', '1/2', '(Max 3): 224,')).toEqual(pass(40));
    expect(costs.at('L10', '9/9', '(Max 3): 224,')).toEqual(pass(40));
    expect(asked).toEqual(['1/1']);
    // Another lair is its own weighing, and a lair nothing can price is remembered as that.
    const unpriced = new LairCosts((room) => {
      asked.push(room);
      return { pass: null, statedLair: true };
    });
    expect(unpriced.at('L10', '2/1', '(Max 1): 9,')).toBeNull();
    expect(unpriced.at('L10', '2/2', '(Max 1): 9,')).toBeNull();
    expect(asked).toEqual(['1/1', '2/1']);
  });

  it('weighs each room for itself where the pass is who came into it, lair text or none', () => {
    const asked: string[] = [];
    const came: Record<string, number> = { '3/1': 12, '3/2': 30 };
    const costs = new LairCosts((room) => {
      asked.push(room);
      return { pass: pass(came[room] ?? 0), statedLair: false };
    });
    // A text naming no row the realm knows: each room is priced by who the wire saw.
    expect(costs.at('L10', '3/1', '(Max 1): 99999,')).toEqual(pass(12));
    expect(costs.at('L10', '3/2', '(Max 1): 99999,')).toEqual(pass(30));
    expect(costs.at('L10', '3/1', '(Max 1): 99999,')).toEqual(pass(12));
    expect(costs.at('L10', '3/2', undefined)).toEqual(pass(30));
    expect(asked).toEqual(['3/1', '3/2']);
  });
});
