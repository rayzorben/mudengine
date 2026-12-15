import { describe, expect, it } from 'vitest';

import { gapOf, idleVerb } from '../IdleRest';

describe('idleVerb', () => {
  it('picks the bigger gap standing, and rests on a tie', () => {
    expect(idleVerb({ hp: 0.1, mana: 0.8, meditates: true }, null)).toBe('med');
    expect(idleVerb({ hp: 0.3, mana: 0.2, meditates: true }, null)).toBe('rest');
    expect(idleVerb({ hp: 0.2, mana: 0.2, meditates: true }, null)).toBe('rest');
    expect(idleVerb({ hp: 0, mana: 0, meditates: true }, null)).toBeNull();
  });

  it('rests for mana where med cannot be sent', () => {
    expect(idleVerb({ hp: 0.1, mana: 0.8, meditates: false }, null)).toBe('rest');
  });

  it('keeps the verb until its own figure is full', () => {
    expect(idleVerb({ hp: 0.5, mana: 0.1, meditates: true }, 'med')).toBe('med');
    expect(idleVerb({ hp: 0.5, mana: 0, meditates: true }, 'med')).toBe('rest');
    expect(idleVerb({ hp: 0.1, mana: 0.5, meditates: true }, 'rest')).toBe('rest');
    expect(idleVerb({ hp: 0, mana: 0.5, meditates: true }, 'rest')).toBe('med');
  });

  it('reads an unknown figure as nothing missing', () => {
    expect(gapOf(null, 100)).toBe(0);
    expect(gapOf(50, null)).toBe(0);
    expect(gapOf(25, 100)).toBe(0.75);
    expect(gapOf(120, 100)).toBe(0);
  });
});
