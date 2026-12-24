import { describe, expect, it } from 'vitest';

import { healthHeldAt, normalizeBlessings } from '../blessings';
import { EMPTY_CHARACTER, type CharacterState } from '../character';

const at = (hp: number | null, hpMax: number | null): CharacterState => ({
  ...structuredClone(EMPTY_CHARACTER),
  vitals: { ...EMPTY_CHARACTER.vitals, hp, hpMax }
});

describe('a bless row cast only below a health share (issue 33)', () => {
  it('is read on a self row, as a fraction or a percent, and dropped on a party row', () => {
    const [self, percent, party, plain] = normalizeBlessings([
      { spell: 'regeneration', target: 'self', belowHealth: 0.7 },
      { spell: 'righteousness', target: 'self', belowHealth: 60 },
      { spell: 'regeneration', target: 'party', belowHealth: 0.7 },
      { spell: 'protection', target: 'self' }
    ]);
    expect(self?.belowHealth).toBe(0.7);
    expect(percent?.belowHealth).toBe(0.6);
    expect(party !== undefined && 'belowHealth' in party).toBe(false);
    expect(plain !== undefined && 'belowHealth' in plain).toBe(false);
  });

  it('waits at or over the share, and never on an unread figure', () => {
    const [row] = normalizeBlessings([{ spell: 'regeneration', belowHealth: 0.7 }]);
    expect(row).toBeDefined();
    if (row === undefined) return;
    expect(healthHeldAt(row, at(70, 100))).toBe(0.7);
    expect(healthHeldAt(row, at(69, 100))).toBeNull();
    expect(healthHeldAt(row, at(null, 100))).toBeNull();
    expect(healthHeldAt(row, at(90, null))).toBeNull();
    const [always] = normalizeBlessings([{ spell: 'protection' }]);
    expect(always === undefined ? 'missing' : healthHeldAt(always, at(100, 100))).toBeNull();
  });
});
