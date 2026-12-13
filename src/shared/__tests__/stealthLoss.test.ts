import { describe, expect, it } from 'vitest';
import { heaviestStealthLoss, type StealthRow } from '../stealthLoss';
import { holdsPerfectStealth, PERFECT_STEALTH_ABILITY, STEALTH_ABILITY } from '../abilities';

const ROWS: Record<number, StealthRow> = {
  690: { name: 'log raft', abilities: [[STEALTH_ABILITY, -125]] },
  691: { name: 'wooden skiff', abilities: [[STEALTH_ABILITY, -100]] },
  14: {
    name: 'chainmail hauberk',
    abilities: [
      [STEALTH_ABILITY, -5],
      [34, -6]
    ]
  },
  2040: { name: 'wooden ladder', abilities: [[STEALTH_ABILITY, -50]] },
  9: { name: 'grey robes' }
};
const item = (id: number): StealthRow | undefined => ROWS[id];

describe('heaviestStealthLoss', () => {
  it('names the row that takes the most, at the threshold or past it', () => {
    expect(heaviestStealthLoss([14, 691, 690, 9], item, 50)).toEqual({
      name: 'log raft',
      stealth: -125
    });
    expect(heaviestStealthLoss([2040], item, 50)).toEqual({ name: 'wooden ladder', stealth: -50 });
  });

  it('is null for light losses, an unknown row and a pack nobody listed', () => {
    expect(heaviestStealthLoss([14, 9, 12345], item, 50)).toBeNull();
    expect(heaviestStealthLoss(null, item, 50)).toBeNull();
  });
});

describe('holdsPerfectStealth', () => {
  it('reads the flag as named, at a figure of zero', () => {
    const at = 1;
    expect(holdsPerfectStealth(null)).toBeNull();
    expect(
      holdsPerfectStealth({ sums: { [PERFECT_STEALTH_ABILITY]: 0 }, complete: true, at })
    ).toBe(true);
    expect(holdsPerfectStealth({ sums: {}, complete: true, at })).toBe(false);
    expect(holdsPerfectStealth({ sums: {}, complete: false, at })).toBeNull();
  });
});
