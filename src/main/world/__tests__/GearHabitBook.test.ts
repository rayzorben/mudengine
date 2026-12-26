import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { GearHabitBook } from '../GearHabitBook';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { setTuning, tuning } from '../../app/tuning';
import { t } from '../../app/i18n';

let dir = '';
let file = '';
let said: string[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-gear-'));
  file = path.join(dir, 'memory', 'gear-paradigm.json');
  said = [];
});

afterEach(() => {
  setTuning(DEFAULT_INTERNAL.tuning);
  fs.rmSync(dir, { recursive: true, force: true });
});

const book = (): GearHabitBook => new GearHabitBook(file, 'paradigm', (m) => said.push(m));
const SHAWL = ['faded shawl', 'mask of the farseer'];

describe("what another player's set is worn for", () => {
  it('is settled by the third sighting, said once, and kept across a restart', () => {
    const store = book();
    const settledBy = [0, 60_000, 120_000, 180_000].map((at) =>
      store.saw('Zooper', SHAWL, 'resting', at)
    );
    expect(settledBy).toEqual([null, null, { purpose: 'resting' }, null]);
    store.close();
    expect(book().purpose('zooper', [...SHAWL].reverse())).toBe('resting');
    expect(book().purpose('Zimmer', SHAWL)).toBeNull();
    expect(said).toEqual([]);
  });

  it('is taken back once the set is worn for something else as well', () => {
    const store = book();
    for (const at of [0, 60_000, 120_000]) store.saw('Zooper', SHAWL, 'resting', at);
    expect(store.saw('Zooper', SHAWL, 'fighting', 180_000)).toEqual({ purpose: null });
    expect(store.purpose('Zooper', SHAWL)).toBeNull();
  });

  it('counts a swap two characters of this client saw together once', () => {
    const store = book();
    for (const at of [0, 60_000]) {
      store.saw('Zooper', SHAWL, 'resting', at);
      store.saw('Zooper', SHAWL, 'resting', at + 5);
    }
    expect(store.purpose('Zooper', SHAWL)).toBeNull();
    store.saw('Zooper', SHAWL, 'resting', 120_000);
    expect(store.purpose('Zooper', SHAWL)).toBe('resting');
  });

  it('drops the set longest unseen past the limit', () => {
    const { records } = tuning();
    setTuning({ ...tuning(), records: { ...records, gearHabitLimit: 2 } });
    const store = book();
    for (const at of [0, 60_000, 120_000]) {
      store.saw('Zooper', ['runed cape'], 'fighting', at);
      store.saw('Zooper', SHAWL, 'resting', at);
    }
    expect(store.purpose('Zooper', ['runed cape'])).toBe('fighting');
    store.saw('Zimmer', ['storm crown'], 'resting', 180_000);
    expect(store.purpose('Zooper', ['runed cape'])).toBeNull();
    expect(store.purpose('Zooper', SHAWL)).toBe('resting');
  });

  it('says a record it cannot read and starts empty', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"version":1,"realm":"paradigm","habits":[{"player":3}]}');
    expect(book().purpose('Zooper', SHAWL)).toBeNull();
    expect(said[0]).toBe(
      t('notices.world.gearHabits.invalidFile', { fileName: path.basename(file) })
    );
  });
});
