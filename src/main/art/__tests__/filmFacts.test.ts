/* Todo 20261210-2329-01: the closest kept living portrait stands in while a new one is made. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FilmFacts, likeness } from '../filmFacts';
import type { PortraitFacts } from '../../../shared/portrait';

const STATS = {
  health: 'healthy',
  strength: 'strong',
  agility: 'nimble',
  charm: 'pleasant',
  intellect: 'bright',
  willpower: 'steady'
};
const RAYZOR = {
  race: 'Halfling',
  class: 'Priest',
  gender: 'male',
  hair: 'shoulder-length silver',
  eyes: 'pale blue',
  ...STATS,
  gear: [
    { slot: 'Head', item: 'runed cowl' },
    { slot: 'Torso', item: 'runed robes' },
    { slot: 'Finger', item: 'silver ring' },
    { slot: 'Finger', item: 'silver ring' }
  ]
} as unknown as PortraitFacts;
const wearing = (head: string): PortraitFacts => ({
  ...RAYZOR,
  gear: [{ slot: 'Head', item: head }, ...RAYZOR.gear.slice(1)]
});

describe('how alike two portraits are', () => {
  it('is whole for the same facts and less for each thing changed', () => {
    expect(likeness(RAYZOR, RAYZOR)).toBe(1);
    const oneHat = likeness(RAYZOR, wearing('holy miter'))!;
    const noRing = likeness(RAYZOR, {
      ...wearing('holy miter'),
      gear: wearing('holy miter').gear.slice(0, 3)
    })!;
    expect(oneHat).toBeLessThan(1);
    expect(noRing).toBeLessThan(oneHat);
  });

  it('never matches another race, class or gender', () => {
    expect(likeness(RAYZOR, { ...RAYZOR, race: 'Kang' })).toBeNull();
    expect(likeness(RAYZOR, { ...RAYZOR, class: 'Paladin' })).toBeNull();
    expect(likeness(RAYZOR, { ...RAYZOR, gender: 'female' })).toBeNull();
    const unread = { ...RAYZOR, gender: undefined };
    expect(likeness(unread, unread)).toBeNull();
  });
});

describe("the kept films' facts", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-facts-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const HASH = '0123456789abcdef0123456789abcdef';

  it('notes each film once', async () => {
    const facts = new FilmFacts(dir);
    expect(await facts.notes(new Set([HASH]))).toEqual([]);
    await facts.note(HASH, RAYZOR);
    await facts.note(HASH, wearing('holy miter'));
    const notes = await facts.notes(new Set([HASH]));
    expect(notes.map((one) => [one.hash, one.facts])).toEqual([[HASH, RAYZOR]]);
  });

  it('removes the notes of films no longer kept, and notes that are not facts', async () => {
    const facts = new FilmFacts(dir);
    const broken = `${HASH.slice(0, 31)}1`;
    await facts.note(HASH, RAYZOR);
    fs.writeFileSync(path.join(dir, `${broken}.json`), '{"race": 3}');
    // A note just written stays though its film was not listed; an old one goes.
    expect(await facts.notes(new Set([broken]))).toEqual([]);
    expect(fs.existsSync(path.join(dir, `${HASH}.json`))).toBe(true);
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(path.join(dir, `${HASH}.json`), old, old);
    expect(await facts.notes(new Set([HASH, broken]))).toHaveLength(1);
    expect(fs.existsSync(path.join(dir, `${broken}.json`))).toBe(false);
    expect(await facts.notes(new Set())).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
