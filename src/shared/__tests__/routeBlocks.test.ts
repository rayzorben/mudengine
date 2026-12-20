import { describe, expect, it } from 'vitest';
import { awaitsSheet } from '../routeBlocks';

/* Soul back from a reconnect (2026-12-20): a door priced before his st answered. */
describe('a block that stands only on what is unread', () => {
  const door = { kind: 'door', at: '1/1', to: '1/2', name: 'Throne Room' } as const;

  it('waits on an unread skill, level or purse, and on the health a room spell is weighed against', () => {
    expect(awaitsSheet({ ...door, pickDifficulty: 1000, picklocks: null, strength: 90 })).toBe(
      true
    );
    expect(awaitsSheet({ ...door, bashDifficulty: 1000, picklocks: 40, strength: null })).toBe(
      true
    );
    expect(
      awaitsSheet({ kind: 'level', at: '1/1', to: '1/2', name: 'Gate', minLevel: 50, level: null })
    ).toBe(true);
  });

  it('does not wait on a block the sheet has already settled', () => {
    expect(
      awaitsSheet({
        ...door,
        pickDifficulty: 1000,
        bashDifficulty: 1000,
        picklocks: 40,
        strength: 90
      })
    ).toBe(false);
    expect(awaitsSheet({ ...door, bashDifficulty: 1000, picklocks: null, strength: 90 })).toBe(
      false
    );
    expect(awaitsSheet({ kind: 'unreachable' })).toBe(false);
    expect(
      awaitsSheet({
        ...door,
        pickDifficulty: 1000,
        picklocks: null,
        strength: 90,
        switchedOff: ['picklocks']
      })
    ).toBe(false);
  });
});
