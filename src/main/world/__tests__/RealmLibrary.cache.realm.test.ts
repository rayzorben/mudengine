/**
 * `RealmLibrary`'s cache of converted realms, against a real Access database
 * (`RealmLibrary.convert.realm.test.ts` has why these are realm tests; what the
 * files share is `realmLibraryHome.ts`).
 */
import { expect, it } from 'vitest';
import fs from 'node:fs';

import {
  REAL_MDB,
  converting,
  copyOfRealm,
  home,
  library,
  useRealmHome,
  withRealm
} from './realmLibraryHome';

useRealmHome();

withRealm('converting a realm somebody chose, and keeping it', () => {
  it('hands the same graph to two characters on one realm', () => {
    const realms = library();
    expect(realms.load(REAL_MDB).graph).toBe(realms.load(REAL_MDB).graph);
  }, 120_000);

  /*
   * Keyed on identity, so editing the realm reconverts. A cache keyed on the
   * path alone would keep routing against a realm that had changed.
   */
  it('reconverts when the file changes underneath it', () => {
    const copy = copyOfRealm(home.dir);
    library().load(copy);
    expect(fs.readdirSync(home.cacheDir)).toHaveLength(1);

    // Same bytes, new modification time: a different thing as far as a cache
    // that cannot afford to be stale is concerned.
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(copy, later, later);
    home.notices = [];
    library().load(copy);
    expect(home.notices.filter((notice) => notice === converting(copy))).toHaveLength(1);
    expect(fs.readdirSync(home.cacheDir)).toHaveLength(2);
  }, 180_000);

  it('leaves no half-written cache behind', () => {
    library().load(REAL_MDB);
    expect(fs.readdirSync(home.cacheDir).filter((file) => /\.tmp-/.test(file))).toEqual([]);
  }, 120_000);
});
