/**
 * A session's way to the route worker, as the client composes it: the worker
 * over the character's realm file. The route panel's long reads and a lap's
 * long legs both go by it. Read when asked, since the worker and the realm
 * come after the session.
 */
import type { SessionId } from '../../shared/ipc';
import type { RouteReadPlanner } from '../world/LapPlanner';
import type { RealmLibrary } from '../world/RealmLibrary';
import type { WorldGraph } from '../world/WorldGraph';
import type { LegWorker } from './LegReads';

/** The worker and the realms, read when asked. */
interface Later {
  reader: RouteReadPlanner | null;
  realms: Pick<RealmLibrary, 'fileOf'> | null;
}

export function routeOffThread(
  worldFor: (id: SessionId) => WorldGraph | undefined,
  later: () => Later
): (id: SessionId) => LegWorker['plan'] {
  return (id) => (ask) => {
    const world = worldFor(id);
    const { reader, realms } = later();
    if (world === undefined || reader === null) return null;
    return reader.read(realms?.fileOf(world) ?? null, world, ask);
  };
}
