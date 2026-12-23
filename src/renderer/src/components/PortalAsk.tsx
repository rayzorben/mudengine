import Icon from './Icon';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { joinNames } from '@shared/values';
import type { RoutePortal } from '@shared/portals';

/**
 * A way through a room portal the character asks about (issue 29: a player
 * kept walking into the vortex without seeing it on the way): each portal
 * named with its step and where it lands, one tick that agrees to them, and
 * one that stops asking about them. Walk, Run and Enter stay off until the
 * first is ticked (`RoutePanel`). Where the panel planned the way around the
 * portal, a press puts it on screen. Tonal, as `FareAsk` is.
 */
export default function PortalAsk({
  portals,
  agreed,
  onAgree,
  keep,
  onKeep,
  roundSteps,
  onRound
}: {
  portals: readonly RoutePortal[];
  agreed: boolean;
  onAgree(on: boolean): void;
  /** Whether *Don't ask again* is ticked. */
  keep: boolean;
  onKeep(on: boolean): void;
  /** The steps of the way around the portal; null where none was planned, or it is on screen. */
  roundSteps: number | null;
  onRound(): void;
}) {
  const portalList = joinNames(
    portals.map((portal) =>
      t('cards.route.portal.one', { say: portal.say, step: portal.step + 1, lands: portal.lands })
    )
  );
  return (
    <div className="route-choice route-portal-ask" data-portals={portals.length} role="group">
      <span className="route-portal-head">
        <Icon name="portal" />
        {portals.length === 1
          ? t('cards.route.portal.headOne')
          : t('cards.route.portal.headMany', { count: portals.length })}
      </span>
      <label className="route-portal-tick" data-agree="">
        <input
          checked={agreed}
          onChange={(event) => onAgree(event.target.checked)}
          type="checkbox"
        />
        {t('cards.route.portal.agree', { portalList })}
      </label>
      <label className="route-portal-tick" data-keep="">
        <input checked={keep} onChange={(event) => onKeep(event.target.checked)} type="checkbox" />
        {portals.length === 1 ? t('cards.route.portal.keepOne') : t('cards.route.portal.keepMany')}
      </label>
      {roundSteps !== null && (
        <button className="route-way" onClick={onRound} onMouseDown={keepFocus} type="button">
          <strong>{t('cards.route.portal.round', { count: roundSteps })}</strong>
        </button>
      )}
    </div>
  );
}
