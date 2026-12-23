/**
 * Why a way through a room portal is not walked unasked (issue 29): the
 * portals it goes through that the character asks about and the press did not
 * agree to (`Errands.portalsUnagreed`), said to the player or to the remote
 * that sent `@goto`, or as what a redrawn plan asks that the pressed one did
 * not. See `src/shared/portals.ts`.
 */
import { t } from '../app/i18n';
import { joinNames } from '../../shared/values';
import type { RoutePortal } from '../../shared/portals';
import type { Route } from '../../shared/world';

/** Each portal as said: what is typed and its step. */
export function portalWords(portals: readonly RoutePortal[]): string[] {
  return portals.map((portal) =>
    t('session.walk.portalOne', { say: portal.say, step: portal.step + 1 })
  );
}

/** The refusal for `route`, or null where every portal it goes through was agreed to or is not asked about. */
export function portalRefusal(
  route: Route,
  unagreed: readonly RoutePortal[],
  by: 'person' | 'remote'
): string | null {
  if (unagreed.length === 0) return null;
  const params = {
    destination: route.steps.at(-1)?.name ?? '',
    portalList: joinNames(portalWords(unagreed))
  };
  return by === 'person'
    ? t('session.walk.portalAsk', params)
    : t('session.walk.portalAskRemote', params);
}
