/**
 * The route panel's map: the way it shows, cut into the boxes the map draws
 * (`routeBoxes`). The way comes back from the window as it was planned, so
 * the picture is of the way on screen and nothing is planned again. Read,
 * never walked, so it answers while disconnected.
 */
import { Invoke, type SessionId } from '../../shared/ipc';
import { routeBoxes, type RouteBox } from '../../shared/routeBoxes';
import type { PageMaps } from '../../shared/routeLegs';
import { asRoomReference, asRoute } from '../../shared/world';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Transport } from '../host/Host';

export interface RouteBoxHandlerDeps {
  transport: Pick<Transport, 'handle'>;
  /** The maps of a character's realm; null with no world data. */
  maps(session: SessionId): PageMaps | null;
}

export function handleRouteBoxes({ transport, maps }: RouteBoxHandlerDeps): void {
  transport.handle(
    Invoke.routeBoxes,
    (_caller, session: SessionId, payload: unknown): RouteBox[] => {
      const route = asRoute(payload);
      if (route === null) throw new Error(t('app.route.invalidPayload'));
      const from = route.steps[0]?.from;
      if (from === undefined || asRoomReference(from) === null) return [];
      const drawn = maps(session);
      return drawn === null ? [] : routeBoxes(route, from, drawn, tuning().world.routeBoxMargin);
    }
  );
}
