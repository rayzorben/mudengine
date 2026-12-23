import { describe, expect, it } from 'vitest';

import { readTimeLeft, TIME_LEFT, writeTimeLeft } from '../timeLeft';
import { collectCommand, notAnItem } from '../lootbox';
import { asRealmOption } from '../realmOptions';

/* The four forms of the realm's handoff (2026-12-06, section 2), each rounded down. */
describe('the time left the server prints', () => {
  it('reads each form as the range it states', () => {
    expect(readTimeLeft('126s')).toEqual({ atLeast: 126, under: 127 });
    expect(readTimeLeft('42m')).toEqual({ atLeast: 2520, under: 2580 });
    expect(readTimeLeft('5h')).toEqual({ atLeast: 18000, under: 21600 });
    expect(readTimeLeft('6d 23h 14m')).toEqual({ atLeast: 602040, under: 602100 });
  });

  it('reads nothing from text in none of the forms', () => {
    for (const text of ['', '5', '5 minutes', '1h 2m', 'soon']) {
      expect(readTimeLeft(text)).toBeNull();
    }
  });

  it('gives a rule the same four forms', () => {
    const whole = new RegExp(`^(?:${TIME_LEFT})$`);
    for (const text of ['126s', '42m', '5h', '6d 23h 14m']) expect(whole.test(text)).toBe(true);
    expect(whole.test('1h 2m')).toBe(false);
  });

  it('writes seconds in the form the server would, which reads back as a range holding them', () => {
    expect(writeTimeLeft(126.9)).toBe('126s');
    expect(writeTimeLeft(299)).toBe('299s');
    expect(writeTimeLeft(300)).toBe('5m');
    expect(writeTimeLeft(2579)).toBe('42m');
    expect(writeTimeLeft(18000)).toBe('5h');
    expect(writeTimeLeft(6 * 86400 + 23 * 3600 + 14 * 60 + 59)).toBe('6d 23h 14m');
    for (const seconds of [0, 59, 301, 3599, 3600, 86399, 86400, 700000]) {
      const range = readTimeLeft(writeTimeLeft(seconds));
      expect(range?.atLeast).toBeLessThanOrEqual(seconds);
      expect(range?.under).toBeGreaterThan(seconds);
    }
  });
});

describe('what the floor lists that is not an item', () => {
  it('keeps a corpse, a lootbox and the board out of what a get takes', () => {
    for (const entry of ['corpse of Brannoc', 'lootbox for Gandalf', "Adventurer's Board"]) {
      expect(notAnItem(entry)).toBe(true);
    }
    for (const entry of ['short sword', 'board', 'lootbox key'])
      expect(notAnItem(entry)).toBe(false);
  });

  it('collects a box by its full name', () => {
    expect(collectCommand('Gandalf')).toBe('collect lootbox for gandalf');
  });
});

describe("a realm menu's option lines", () => {
  it('reads the four and nothing else', () => {
    expect(asRealmOption('Lootboxes')).toBe('Lootboxes');
    expect(asRealmOption(' Personal Monster Spawns ')).toBe('Personal Monster Spawns');
    expect(asRealmOption('Hang Penalties')).toBeNull();
    expect(asRealmOption(undefined)).toBeNull();
  });
});
