/**
 * A realm's database as the converter reads it: `source` with what its export
 * got wrong put right from the shipped tables in `dir` (`roomCorrections.ts`,
 * `blockCorrections.ts`). The build script and a player's own conversion read
 * a realm through this one place.
 */
import { loadBlockCorrections, withMissingBlocks } from './blockCorrections';
import type { RealmSource } from './RealmSource';
import { correctedSource, loadRoomCorrections } from './roomCorrections';

export function correctedRealm(
  source: RealmSource,
  dir: string,
  notify?: (message: string) => void
): RealmSource {
  return withMissingBlocks(
    correctedSource(source, loadRoomCorrections(dir, notify)),
    loadBlockCorrections(dir, notify)
  );
}
