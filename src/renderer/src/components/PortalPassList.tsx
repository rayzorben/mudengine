/**
 * The vortexes a character goes through without being asked
 * (`automation.movement.portalsWithoutAsking`, issue 29), each with Forget,
 * which takes it off. A row is added by *Use this vortex and remember* on the
 * route panel, never typed: what is said and where is the realm's, read off the way.
 */
import Icon from './Icon';
import { t } from '../lib/i18n';
import type { PortalPass } from '@shared/portals';

export interface PortalPassListProps {
  passes: readonly PortalPass[];
  onChange(passes: PortalPass[]): void;
}

export default function PortalPassList({ passes, onChange }: PortalPassListProps) {
  return (
    <div className="settings-list" data-portal-passes="">
      {passes.length === 0 ? (
        <p className="settings-note">{t('settings.movement.portalPassesNone')}</p>
      ) : (
        <ul className="settings-steps settings-pairs">
          {passes.map((pass, index) => (
            <li key={`${pass.room} ${pass.say}`}>
              <div className="blessing-line">
                <Icon name="portal" />
                <span>
                  {t('settings.movement.portalPass', {
                    say: pass.say,
                    room: pass.room,
                    lands: pass.lands
                  })}
                </span>
                <button
                  className="quiet"
                  onClick={() => onChange(passes.filter((_, at) => at !== index))}
                  type="button"
                >
                  {t('settings.movement.portalAskAgain')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
