/**
 * A session's way to the route worker, as the client composes it: the worker
 * over the character's realm file. The route panel's long reads and a lap's
 * long legs both go by it. Read when asked, since the worker and the realm
 * come after the session. The loop preview's lap legs go by it too
 * (`lapLegOffThread`).
 */
import type { SessionId } from '../../shared/ipc';
import type { RouteReadPlanner } from '../world/LapPlanner';
import type { RealmLibrary } from '../world/RealmLibrary';
import type { WorldGraph } from '../world/WorldGraph';
import { t } from '../app/i18n';
import type { RoomId, Route } from '../../shared/world';
import type { LapLegs } from './Errands';
import { LapLegReads } from './LapLegReads';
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

/**
 * A lap's leg for a session, held to `ms` of this thread and past that
 * planned on the route worker (`LapLegReads`); the hand-over goes into the
 * character's activity record under `route`.
 */
export function lapLegOffThread(
  errandsOf: (id: SessionId) => LapLegs | undefined,
  plan: (id: SessionId) => LegWorker['plan'],
  record: (id: SessionId, tag: string, text: string) => void
): (
  id: SessionId,
  from: RoomId,
  to: RoomId,
  ms: number
) => Route | string | Promise<Route | string> {
  return (id, from, to, ms) => {
    const errands = errandsOf(id);
    if (errands === undefined) return t('app.session.notConnected');
    const worker = { plan: plan(id), record: (text: string) => record(id, 'route', text) };
    return new LapLegReads({ errands, worker }).leg(from, to, ms);
  };
}
