import { describe, expect, it } from 'vitest';

import { DEFAULT_INTERNAL } from '@shared/internal';
import type { Direction } from '@shared/world';
import { TILE } from '../compass';
import {
  comesInAt,
  revealAt,
  revealed,
  ribbonAt,
  tileSideAt,
  type RevealRoom,
  type RevealTiers
} from '../mapReveal';

/*
 * The user, 2026-12-06, the "landmarks first" mockup: zoomed right out the map
 * draws no room tiles, and zooming in brings them back a few at a time.
 */

const view = DEFAULT_INTERNAL.tuning.view;
const TIERS: RevealTiers = {
  fork: view.mapRevealFork,
  deadEnd: view.mapRevealDeadEnd,
  lair: view.mapRevealLair,
  between: view.mapRevealBetween,
  betweenSteps: view.mapRevealBetweenSteps
};

const room = (exits: Direction[], extra: Partial<RevealRoom> = {}): RevealRoom => ({
  id: '1/1',
  kind: 'room',
  exits,
  ...extra
});
const comesIn = (node: RevealRoom): number => comesInAt(node, TIERS);

describe('how far in the tiles have come', () => {
  it('is nothing at the shape size and below, and every room from the dense end up', () => {
    expect(revealAt(3, 5, 10)).toBe(0);
    expect(revealAt(5, 5, 10)).toBe(0);
    expect(revealAt(10, 5, 10)).toBe(1);
    expect(revealAt(40, 5, 10)).toBe(1);
  });

  it('rises evenly between the two', () => {
    expect(revealAt(6, 5, 10)).toBeCloseTo(0.2);
    expect(revealAt(7.5, 5, 10)).toBeCloseTo(0.5);
  });

  it('draws every room where the two sizes are tuned the wrong way round', () => {
    expect(revealAt(7, 10, 5)).toBe(1);
  });
});

describe('which rooms come in first', () => {
  const first = comesIn(room(['n', 's'], { kind: 'shop' }));

  it('puts a shop, a bank, a boss, a way off the plane and a meeting of four ways first', () => {
    expect(comesIn(room(['n'], { kind: 'bank' }))).toBe(first);
    expect(comesIn(room(['n', 's'], { boss: { name: 'Bone Lich', regenHours: 2 } }))).toBe(first);
    expect(
      comesIn(room(['n', 's'], { away: [{ kind: 'up', to: '2/1', name: 'Loft', command: 'u' }] }))
    ).toBe(first);
    expect(comesIn(room(['n', 's'], { kind: 'stairs' }))).toBe(first);
    expect(comesIn(room(['n', 'e', 's', 'w']))).toBe(first);
  });

  it('then a fork, then a dead end, then a lair, then the rooms between', () => {
    const fork = comesIn(room(['n', 'e', 's']));
    const end = comesIn(room(['n']));
    const lair = comesIn(room(['n', 's'], { kind: 'lair' }));
    const between = comesIn(room(['n', 's']));
    expect(first).toBeLessThan(fork);
    expect(fork).toBeLessThan(end);
    expect(end).toBeLessThan(lair);
    expect(lair).toBeLessThan(between);
    expect(between).toBeLessThan(1);
  });

  it('brings a lair at a fork in with the forks', () => {
    expect(comesIn(room(['n', 'e', 's'], { kind: 'lair' }))).toBe(comesIn(room(['n', 'e', 's'])));
  });

  it('spreads the rooms between over several steps, each by its own id', () => {
    const ids = Array.from({ length: 40 }, (_, at) => `1/${at}`);
    const steps = new Set(ids.map((id) => comesIn(room(['n', 's'], { id }))));
    expect(steps.size).toBeGreaterThan(3);
    expect(comesIn(room(['n', 's'], { id: '1/7' }))).toBe(comesIn(room(['e', 'w'], { id: '1/7' })));
  });

  it('brings every room between in at once where the steps are tuned to none', () => {
    const none = { ...TIERS, betweenSteps: 0 };
    expect(comesInAt(room(['n', 's'], { id: '1/7' }), none)).toBe(TIERS.between);
  });

  it('shows nothing at no reveal, the first rooms just past it, and every room at one', () => {
    const shop = room(['n'], { kind: 'shop' });
    const between = room(['n', 's']);
    expect(revealed(shop, 0, TIERS)).toBe(false);
    expect(revealed(shop, 0.01, TIERS)).toBe(true);
    expect(revealed(between, 0.01, TIERS)).toBe(false);
    expect(revealed(between, 1, TIERS)).toBe(true);
  });
});

describe('the sizes that follow the reveal', () => {
  it('draws the first tiles nearly a cell across and ends at the ordinary tile', () => {
    expect(tileSideAt(0)).toBeGreaterThan(TILE.side);
    expect(tileSideAt(0)).toBeLessThan(10);
    expect(tileSideAt(1)).toBe(TILE.side);
  });

  it('draws the ribbon widest with no tiles on it, then thinner and dimmer as they come in', () => {
    expect(ribbonAt(0).width).toBeGreaterThan(ribbonAt(0.01).width);
    expect(ribbonAt(0.01).width).toBeGreaterThan(ribbonAt(1).width);
    // Under the first tiles it is narrower than they are, so each stands out of it.
    expect(ribbonAt(0.01).width).toBeLessThan(tileSideAt(0.01));
    expect(ribbonAt(0).opacity).toBeGreaterThan(ribbonAt(1).opacity);
    expect(ribbonAt(2)).toEqual(ribbonAt(1));
  });
});
