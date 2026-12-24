/**
 * The route panel's map: the way it shows, drawn whole on one sheet
 * (`wholeSheet`). The way comes back from the window as it was planned, so
 * the picture is of the way on screen and nothing is planned again. Read,
 * never walked, so it answers while disconnected.
 */
import { Invoke, type SessionId } from '../../shared/ipc';
import { wholeSheet, type PageMaps, type RouteSheet } from '../../shared/routeLegs';
import { asRoomReference, asRoute } from '../../shared/world';
import { t } from '../app/i18n';
import type { Transport } from '../host/Host';

export interface RouteSheetHandlerDeps {
  transport: Pick<Transport, 'handle'>;
  /** The maps of a character's realm; null with no world data. */
  maps(session: SessionId): PageMaps | null;
}

export function handleRouteSheet({ transport, maps }: RouteSheetHandlerDeps): void {
  transport.handle(
    Invoke.routeSheet,
    (_caller, session: SessionId, payload: unknown): RouteSheet | null => {
      const route = asRoute(payload);
      if (route === null) throw new Error(t('app.route.invalidPayload'));
      const from = route.steps[0]?.from;
      if (from === undefined || asRoomReference(from) === null) return null;
      const drawn = maps(session);
      return drawn === null ? null : wholeSheet(route, from, drawn);
    }
  );
}
