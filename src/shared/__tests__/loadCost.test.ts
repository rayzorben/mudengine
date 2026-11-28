import { describe, expect, it } from 'vitest';

import type { Coins } from '../character';
import { coinWeight, coinWeightChanged } from '../coins';
import { legRounds, loadCost, type LoadCostInput } from '../loadCost';

const NO_COINS: Coins = { runic: 0, platinum: 0, gold: 0, silver: 0, copper: 0 };

/*
 * Rayzor on Paradigm, OCI 2026-11-28 01:39: 1681/2904, a step 1798ms send to
 * `Obvious exits:`, a round 5046ms, 2,000 gold crowns and a platinum piece.
 * Kills two steps apart came a round apart and kills three steps apart two.
 */
const rayzor = (over: Partial<LoadCostInput> = {}): LoadCostInput => ({
  stepMs: 1798,
  roundMs: 5046,
  encumbrance: 1681,
  encumbranceMax: 2904,
  legSteps: [1, 2, 3, 3, 4, 2, 3, 1],
  coins: { ...NO_COINS, platinum: 1, gold: 2000 },
  ...over
});

describe('rounds a leg takes', () => {
  it('matches the kill-to-kill times in the captures', () => {
    expect(legRounds(2, 1798, 5046)).toBe(1);
    expect(legRounds(3, 1798, 5046)).toBe(2);
    expect(legRounds(4, 1798, 5046)).toBe(2);
    // At 67% a step was 2031ms: two steps still made the round.
    expect(legRounds(2, 2031, 5046)).toBe(1);
  });
});

describe('what the load costs a loop', () => {
  it('says the part of the step that is the load', () => {
    const cost = loadCost(rayzor());
    // 1100 + (1681/2904)² × 2000 is 1770; the 28ms over it is the wire.
    expect(cost?.loadMs).toBe(670);
    expect(cost?.stepMs).toBe(1798);
    expect(cost?.legs).toBe(8);
  });

  it('says the least weight that brings the three-step legs inside one round', () => {
    const lighter = loadCost(rayzor())?.lighter;
    expect(lighter?.legs).toBe(3);
    // A step under 1.65s: a load near 51%.
    expect(lighter?.weight).toBeGreaterThan(150);
    expect(lighter?.weight).toBeLessThan(260);
    // The 2,001 coins weigh 667 and change into far fewer.
    expect(lighter?.coins?.enough).toBe(true);
    expect(lighter?.coins?.weight).toBeGreaterThan(600);
  });

  it('says nothing to shed when every leg already takes one round', () => {
    const cost = loadCost(rayzor({ legSteps: [1, 2, 2] }));
    expect(cost?.loadMs).toBe(670);
    expect(cost?.lighter).toBeNull();
  });

  it('says nothing to shed when no weight would do it', () => {
    // Five steps cannot fit one round at the 1.1s an empty pack walks at.
    expect(
      loadCost(rayzor({ legSteps: [5], roundMs: 5046, stepMs: 1128, encumbrance: 0 }))?.lighter
    ).toBeNull();
  });

  it('claims nothing about the load where the step does not follow it', () => {
    // Festus: 1.04s a step at 81%, where the formula says 2.4s.
    const cost = loadCost(rayzor({ stepMs: 1036, encumbrance: 9157, encumbranceMax: 11214 }));
    expect(cost).toMatchObject({ stepMs: 1036, loadMs: null, lighter: null });
  });

  it('is unknown while the step, the round or the pack is unread', () => {
    expect(loadCost(rayzor({ stepMs: null }))).toBeNull();
    expect(loadCost(rayzor({ roundMs: null }))).toBeNull();
    expect(loadCost(rayzor({ encumbrance: null }))).toMatchObject({ loadMs: null, lighter: null });
  });

  it('leaves the coins out while a count is unread', () => {
    const lighter = loadCost(rayzor({ coins: { ...NO_COINS, gold: null } }))?.lighter;
    expect(lighter?.weight).toBeGreaterThan(0);
    expect(lighter?.coins).toBeNull();
  });
});

describe('what coins weigh', () => {
  it('is three coins of any kind to one', () => {
    // 754 and 777 gold crowns were 8 apart on the encumbrance line.
    const gold = (count: number): number | null => coinWeight({ ...NO_COINS, gold: count });
    expect((gold(777) ?? 0) - (gold(754) ?? 0)).toBe(8);
    expect(coinWeight({ ...NO_COINS, gold: 2, silver: 2, copper: 2 })).toBe(2);
    expect(coinWeight({ ...NO_COINS, gold: null })).toBeNull();
  });

  it('weighs the same money as the fewest coins', () => {
    // 2,000 gold and a platinum is 21 platinum.
    expect(coinWeightChanged({ ...NO_COINS, platinum: 1, gold: 2000 })).toBe(7);
    expect(coinWeightChanged({ ...NO_COINS, gold: null })).toBeNull();
  });
});
