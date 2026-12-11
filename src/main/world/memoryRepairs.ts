/**
 * Once-only repairs of a memory file (`memory/<character>.json` and
 * `memory/realm-<world>.json`), run by `WorldMemory` as it reads the file
 * (`fileRepairs.ts` has how a step runs once).
 */
import { t } from '../app/i18n';
import { WAY_REASONS, type DiscoveryReason } from '../../shared/memory';
import type { FileRepair } from './fileRepairs';

/**
 * Every found way (todo 151, the user 2026-10-15: delete all learned rooms
 * from all characters). A build without the fix wrote a step from the room the
 * client believed it stood in: after an arrival nothing typed caused (a skiff,
 * a summons) whose name line was lost, the old room was kept under the new
 * room's exits, and the next `e` was written down as a way from Silvermere
 * into Newhaven. Which records are wrong cannot be told from the file, so all
 * go; a real one is learned again the next time it is walked. A shop's stock
 * is kept: it never depended on where the character stood.
 */
const foundWaysForgotten: FileRepair = {
  id: 'found-ways-forgotten-2026-10',
  why: (count) =>
    count === 1
      ? t('notices.world.memory.foundWaysForgotten.one', { count })
      : t('notices.world.memory.foundWaysForgotten.many', { count }),
  apply: withoutWays
};

/**
 * Every found way again (the user, 2026-12-10). A build without the fix wrote
 * the next room to arrive as where the last unnamed word led, however long
 * after: Festus's `vlwa` (vile ward) cast aboard the Swiftwind was written
 * as a way to the beach the boat landed at 24s later, and `prev`, `grze` and
 * `gbls` the same. None of the 21 ways in 831 OCI session logs was a real
 * one, and the file does not say when the room arrived, so all go.
 */
const lateWaysForgotten: FileRepair = {
  id: 'late-ways-forgotten-2026-12',
  why: (count) =>
    count === 1
      ? t('notices.world.memory.lateWaysForgotten.one', { count })
      : t('notices.world.memory.lateWaysForgotten.many', { count }),
  apply: withoutWays
};

/**
 * Every found way a third time (the user, 2026-12-11). A build without the fix
 * filed no claim for a typed `sys go`, which on MajorMUD prints no room, so
 * the next step's room, or the party leader's, was written as a way out of the
 * room the go had left: `u` from the Dark Cave to Newhaven, Arena, and `u`
 * from five rooms to the Temple Healer after a party's `sys go sil`. All seven
 * ways in the OCI files were of this kind or a look's room read as a step, so
 * all go.
 */
const teleportWaysForgotten: FileRepair = {
  id: 'teleport-ways-forgotten-2026-12',
  why: (count) =>
    count === 1
      ? t('notices.world.memory.teleportWaysForgotten.one', { count })
      : t('notices.world.memory.teleportWaysForgotten.many', { count }),
  apply: withoutWays
};

/** The file with every found way dropped and the rest kept. */
function withoutWays(file: Parameters<FileRepair['apply']>[0]): ReturnType<FileRepair['apply']> {
  const rows = file['discoveries'];
  if (!Array.isArray(rows)) return { file, removed: 0 };
  const kept = rows.filter(
    (row: unknown) =>
      typeof row !== 'object' ||
      row === null ||
      !WAY_REASONS.has((row as { reason?: unknown }).reason as DiscoveryReason)
  );
  return { file: { ...file, discoveries: kept }, removed: rows.length - kept.length };
}

/** In the order they run. A new step goes at the end, with an id never used before. */
export const MEMORY_REPAIRS: readonly FileRepair[] = [
  foundWaysForgotten,
  lateWaysForgotten,
  teleportWaysForgotten
];
