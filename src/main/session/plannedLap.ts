/**
 * What a loop's lap walks, leg by leg, for whoever reads a lap before or
 * beside walking it: the route panel's drawing (`loopPreviewHandlers`) and
 * the steps the map's trail fades over (`walkedHandlers`). A turn of the event
 * loop before each leg, since a long loop is two dozen plans.
 */
import type { SessionId } from '../../shared/ipc';
import type { RoomId, Route, RouteStep } from '../../shared/world';
import { t } from '../app/i18n';
import { nextTurn } from '../app/nextTurn';

/** A lap's leg for a character, held to `ms` of this thread and past that planned on the route worker. */
export type LapLeg = (
  session: SessionId,
  from: RoomId,
  to: RoomId,
  ms: number
) => Route | string | Promise<Route | string>;

/** A leg to the stop at index `to`: its steps, none where it is stood in, or why there is no way. */
export type LapWalked =
  { to: number; steps: readonly RouteStep[] } | { to: number; refused: string };

/**
 * The legs from the first stop through the rest and back to it, a bounce
 * loop's one way. Ends at the first leg refused, or once `over` says so.
 */
export async function* plannedLap(
  stops: ReadonlyArray<RoomId | null>,
  bounce: boolean,
  legOf: (from: RoomId, to: RoomId) => ReturnType<LapLeg>,
  over: () => boolean = () => false
): AsyncGenerator<LapWalked> {
  let from = stops[0] ?? null;
  if (from === null) {
    yield { to: 0, refused: t('app.loop.stopNotPlaced') };
    return;
  }
  for (let leg = 1; leg < stops.length + (bounce ? 0 : 1); leg += 1) {
    const to = leg % stops.length;
    const room: RoomId | null = stops[to] ?? null;
    if (room === null) {
      yield { to, refused: t('app.loop.stopNotPlaced') };
      return;
    }
    if (room === from) {
      yield { to, steps: [] };
      continue;
    }
    await nextTurn();
    if (over()) return;
    const route = await legOf(from, room);
    if (over()) return;
    if (typeof route === 'string' || route.blocked) {
      const refused = typeof route === 'string' ? route : (route.reason ?? t('app.loop.noWay'));
      yield { to, refused };
      return;
    }
    yield { to, steps: route.steps };
    from = room;
  }
}
