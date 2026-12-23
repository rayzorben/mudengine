/**
 * Where a session's walk is timed from (`ArrivalReads`), as the client
 * composes it: the route reads' worker over the character's realm file, and
 * the character's fight log. Read when asked, since the worker, the realm and
 * the log all come after the session.
 */
import type { FightSummary } from '../../shared/fights';
import type { SessionId } from '../../shared/ipc';
import type { ArrivalPlanner } from '../world/arrivalRead';
import type { RealmLibrary } from '../world/RealmLibrary';
import type { WorldGraph } from '../world/WorldGraph';
import type { ArrivalSources } from './ArrivalReads';
import type { FightLog } from './FightLog';
import { mobResolver } from './mapKills';

/** The worker and the realms, read when asked. */
interface Later {
  reader: ArrivalPlanner | null;
  realms: Pick<RealmLibrary, 'fileOf'> | null;
}

export function arrivalSources(
  worldFor: (id: SessionId) => WorldGraph | undefined,
  logs: ReadonlyMap<SessionId, Pick<FightLog, 'summaries'>>,
  later: () => Later
): (id: SessionId) => ArrivalSources {
  return (id) => ({
    weigh: async (rooms, { family, weighing }) => {
      const world = worldFor(id);
      const { reader, realms } = later();
      if (world === undefined) return 'no world database';
      if (reader === null) return 'no route worker';
      const weighed = await reader.arrival(realms?.fileOf(world) ?? null, {
        rooms,
        family,
        weighing
      });
      return weighed ?? 'the realm has no file for the route worker, or the worker failed';
    },
    fightMs: async (names) => {
      const world = worldFor(id);
      const log = logs.get(id);
      const read =
        world === undefined || log === undefined
          ? new Map<string, FightSummary>()
          : await log.summaries(names, mobResolver(world));
      const times = new Map<string, number>();
      for (const [name, summary] of read) {
        if (summary.meanMs !== null) times.set(name, summary.meanMs);
      }
      return times;
    }
  });
}
