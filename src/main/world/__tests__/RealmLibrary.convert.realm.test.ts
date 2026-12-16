/**
 * `RealmLibrary` against a real Access database.
 *
 * Split out of `RealmLibrary.test.ts` because these are the only tests in the
 * unit suite that do a minute of real work: converting 57,511 rooms takes
 * about three seconds, seven conversions ran on every `npm test`, and this one
 * file set the wall-clock of the whole suite. They are **not** optional — the
 * whole point of this path is reading a real database, and a fixture would
 * prove the caching and nothing about the thing being cached — so they run in
 * `npm run test:realm` and in the pre-commit gate, and are excluded from the
 * iteration loop only. What the files share is `realmLibraryHome.ts`.
 */
import { expect, it } from 'vitest';
import path from 'node:path';

import { REAL_MDB, converting, home, library, useRealmHome, withRealm } from './realmLibraryHome';

useRealmHome();

withRealm('converting a realm somebody chose', () => {
  it('reads it, and uses it instead of the shipped one', () => {
    const loaded = library().load(REAL_MDB);
    expect(loaded.problem).toBeUndefined();
    // Not the three-room fixture: this is the real realm.
    expect(loaded.graph.size).toBeGreaterThan(50_000);
    // Named after the file it was built from, archive and all: provenance is
    // half of what a converted realm is for.
    expect(loaded.source).toContain(path.basename(REAL_MDB));
  }, 120_000);

  it('converts once and reads the cache after that', () => {
    library().load(REAL_MDB);
    expect(home.notices.filter((notice) => notice === converting(REAL_MDB))).toHaveLength(1);

    // A second library, as a second launch would be: the cache is on disk.
    home.notices = [];
    const loaded = library().load(REAL_MDB);
    expect(loaded.graph.size).toBeGreaterThan(50_000);
    expect(home.notices).not.toContain(converting(REAL_MDB));
  }, 120_000);

  it('is held only once a session has loaded it, and never converted by asking', () => {
    const realms = library();
    expect(realms.held(REAL_MDB)).toBeNull();
    expect(home.notices).not.toContain(converting(REAL_MDB));
    const loaded = realms.load(REAL_MDB).graph;
    expect(realms.held(REAL_MDB)).toBe(loaded);
  }, 120_000);
});
