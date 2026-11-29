/**
 * Reading MegaMUD's recorded paths (`mega-paramud/Default/*.mp`) against a
 * realm, shared by `build-loops.mjs` and `build-rooms.mjs`. The file format is
 * in `docs/mega-paramud.md`.
 */
import path from 'node:path';

import { WorldGraph } from '../../src/main/world/WorldGraph.ts';
import { RealmLibrary } from '../../src/main/world/RealmLibrary.ts';

export const idOf = (room) => `${room.map}/${room.room}`;

/**
 * The realm the paths were recorded against: `mega-paramud` is Paradigm's,
 * the shipped world, unless a database is named. Replaying them through stock
 * GreaterMUD fits 7 loops of 488, since the room numbers are another realm's.
 */
export function recordedRealm(database) {
  return database
    ? new RealmLibrary({
        shippedDir: path.resolve('resources/world'),
        cacheDir: path.join(path.dirname(path.resolve('resources/config/user.yaml')), 'realms'),
        notify: (message) => console.log(`  ${message}`)
      }).load(database).graph
    : WorldGraph.load(path.resolve('resources/world/paradigm.jsonl.gz'));
}

export {
  coordinateTail,
  replay,
  startRoom,
  stepLines
} from '../../src/main/world/megamudImport.ts';
