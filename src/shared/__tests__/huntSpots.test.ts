import { describe, expect, it } from 'vitest';

import { isSpotKey, lairKey, loopKey } from '../huntSpots';

describe('a hunting spot’s key', () => {
  it('tells a lair place from a loop of the same name', () => {
    expect(lairKey('1-297-312')).toBe('lair:1-297-312');
    expect(loopKey('1-297-312')).toBe('loop:1-297-312');
  });

  it('knows its own keys, one-room grounds included', () => {
    for (const key of [lairKey('1-297-312'), lairKey('npc-1-44'), lairKey('seen-1-2150')]) {
      expect(isSpotKey(key)).toBe(true);
    }
    // A loop is named by its player: a colon in the name is still a loop.
    expect(isSpotKey(loopKey('Slums: north'))).toBe(true);
  });

  it('knows none of the keys the survey used before 2026-11-28', () => {
    // `lair:<most>:<rows>:<delay>`, with and without a stated delay.
    expect(isSpotKey('lair:2:5,7:3')).toBe(false);
    expect(isSpotKey('lair:1:12:')).toBe(false);
    expect(isSpotKey('resident:44')).toBe(false);
    expect(isSpotKey('seen:1/2150')).toBe(false);
  });
});
