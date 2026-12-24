import Icon from './Icon';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { saysVortex, type RoutePortal } from '@shared/portals';

/**
 * A way through a vortex or the Negative Power Plane (issue 29: a player kept
 * walking into the vortex without seeing it), said big, with its two answers
 * (Ray picked the two-button mockup, 2026-12-23): *Use this vortex and
 * remember* walks it and stops asking about these vortexes; *Disable routes
 * through vortex* turns on *Do not use vortex or NPP* and plans the room
 * again. Walk, Run and Enter wait for one of them (`RoutePanel`).
 */
export default function PortalAsk({
  portals,
  stepCount,
  roundSteps,
  onTake,
  onAvoid
}: {
  portals: readonly RoutePortal[];
  /** The steps of the way on screen. */
  stepCount: number;
  /** The steps of the way around the vortex; null where none was planned. */
  roundSteps: number | null;
  onTake(): void;
  onAvoid(): void;
}) {
  return (
    <div className="route-vortex-ask" data-portals={portals.length} role="group">
      <div className="route-vortex-head">
        <span aria-hidden="true" className="route-vortex-mark">
          <Icon name="portal" />
        </span>
        <span>
          {/* A portal of the Negative Power Plane is not a vortex, and is not called one. */}
          {portals.every((portal) => saysVortex(portal.say)) ? (
            <>
              <strong>
                {portals.length === 1
                  ? t('cards.route.portal.headOne')
                  : t('cards.route.portal.headMany', { count: portals.length })}
              </strong>
              <small>{t('cards.route.portal.what')}</small>
            </>
          ) : (
            <>
              <strong>{t('cards.route.portal.headPlane')}</strong>
              <small>{t('cards.route.portal.whatPlane')}</small>
            </>
          )}
        </span>
      </div>
      {portals.map((portal) => (
        <div className="route-vortex-facts" key={`${portal.room} ${portal.say}`}>
          <span>{t('cards.route.portal.step', { step: portal.step + 1, count: stepCount })}</span>
          <span>{t('cards.route.portal.said', { say: portal.say })}</span>
          <span>{t('cards.route.portal.lands', { lands: portal.lands })}</span>
        </div>
      ))}
      <div className="route-vortex-answers">
        <button
          className="route-vortex-take"
          data-answer="take"
          onClick={onTake}
          onMouseDown={keepFocus}
          type="button"
        >
          <Icon name="portal" />
          <span>
            <strong>{t('cards.route.portal.take')}</strong>
            <small>{t('cards.route.portal.takeSays')}</small>
          </span>
        </button>
        <button
          className="route-vortex-avoid"
          data-answer="avoid"
          onClick={onAvoid}
          onMouseDown={keepFocus}
          type="button"
        >
          <Icon name="close" />
          <span>
            <strong>{t('cards.route.portal.avoid')}</strong>
            <small>
              {roundSteps === null
                ? t('cards.route.portal.avoidSays')
                : t('cards.route.portal.avoidSaysRound', { count: roundSteps })}
            </small>
          </span>
        </button>
      </div>
    </div>
  );
}
