import { afterEach, beforeEach, describe } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { RealmLibrary } from '../RealmLibrary';
import { t } from '../../app/i18n';

/**
 * What every `RealmLibrary.*.realm.test.ts` shares: a fresh directory per test
 * with a stand-in bundled world, the library over it, and the real realm.
 *
 * One file was 131 of CI's 133 seconds of realm tests (2026-12-15): vitest
 * runs the tests in a file in turn, and each of these converts 57,511 rooms.
 * Split by what they prove, the files run side by side.
 */

/**
 * The realm the repository ships, so this runs on any checkout.
 *
 * It named one developer's Dropbox until 2026-08-27, which meant the
 * conversion path was covered on exactly one computer and silently skipped
 * everywhere else — including CI, where a skipped test and a passing one read
 * the same. `MUDENGINE_TEST_MDB` points it at another realm.
 *
 * **And the name is a dependency, which the skip hides.** The Paradigm realm
 * was renamed `default-pmud.mdb` on 2026-09-02 and this went on saying
 * `data-Paradigm-1.9-TEST.mdb`, so `npm run gate` printed *All checks passed*
 * with all six of these skipped — the exact failure the paragraph above is
 * about, from the other direction. A missing file is a legitimate reason to
 * skip on somebody else's checkout and a silent hole on the one that has it,
 * and nothing distinguishes the two. Whoever renames it next has to come here.
 * It has happened twice now: the realms were zipped on 2026-09-04 and this
 * names the archive, which is the shape the repository keeps them in.
 *
 * **And the archive is the point, not an inconvenience it works around.** This
 * is the only test that converts a real realm out of a real zip, so it is what
 * proves `RealmSource` reads one — the loose `.mdb` it used to name is not in
 * the repository any more, and a fixture would prove the fixture.
 */
export const REAL_MDB = process.env['MUDENGINE_TEST_MDB'] ?? path.resolve('mdb/pmud.zip');

/** The directories a test works in, fresh for each, and what the library said. */
export const home: { dir: string; shippedDir: string; cacheDir: string; notices: string[] } = {
  dir: '',
  shippedDir: '',
  cacheDir: '',
  notices: []
};

/** A realm file in the shape `build-world.mjs` emits. */
export function writeWorld(file: string, source: string, rooms: number): void {
  const header = JSON.stringify({ v: 2, source, rooms, generatedAt: 'x', items: [] });
  const lines = Array.from({ length: rooms }, (_, i) =>
    JSON.stringify({ m: 1, r: i + 1, n: `Room ${i + 1}`, x: {} })
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, zlib.gzipSync([header, ...lines].join('\n') + '\n'));
}

/** What the library says as it starts converting a database. */
export const converting = (file: string): string =>
  t('notices.world.converting', { file: path.basename(file) });

export const library = (): RealmLibrary =>
  new RealmLibrary({
    shippedDir: home.shippedDir,
    cacheDir: home.cacheDir,
    notify: (message) => home.notices.push(message)
  });

/** Registers the fresh directory around each test of the calling file. */
export function useRealmHome(): void {
  beforeEach(() => {
    home.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-realms-'));
    home.shippedDir = path.join(home.dir, 'world');
    home.cacheDir = path.join(home.dir, 'realms');
    home.notices = [];
    // A three-room stand-in for the default bundled world, so a fallback is
    // told from a conversion by size alone.
    writeWorld(path.join(home.shippedDir, 'paradigm.jsonl.gz'), 'paradigm', 3);
  });

  afterEach(() => {
    fs.rmSync(home.dir, { recursive: true, force: true });
  });
}

/*
 * The cache is keyed on what the file *is*, not where it lives. A cache keyed
 * on the path alone goes stale in silence, which here means planning routes
 * against a realm that has changed underneath you.
 *
 * Skipped where no realm database is present, so the suite still runs on a
 * checkout that has never seen one.
 */
export function withRealm(name: string, body: () => void): void {
  (fs.existsSync(REAL_MDB) ? describe : describe.skip)(name, body);
}

/**
 * A copy of the realm, under a name of this test's choosing.
 *
 * **Keeping the extension**, because the extension is how `openRealm` chooses a
 * reader: a `.zip` copied to `realm.mdb` is handed to the Access reader, which
 * refuses it, and the conversion these tests are about never happens. The
 * symptom was an empty cache directory and an assertion about pruning — which
 * is a long way from the cause.
 */
export const copyOfRealm = (into: string): string => {
  const copy = path.join(into, `realm${path.extname(REAL_MDB)}`);
  fs.copyFileSync(REAL_MDB, copy);
  return copy;
};
