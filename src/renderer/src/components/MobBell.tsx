/**
 * The bell on a boss's regen time: whether the `boss-due` alert is on for
 * this character, and how early it rings. It states the alert row and does
 * not change it: the row is set in Settings, Alerts, where the tooltip says
 * to look (`bossBell`).
 */
import Icon from './Icon';
import type { BossBell } from '../lib/bossBell';
import { clockText } from '@shared/clockText';
import { t } from '../lib/i18n';

export default function MobBell({ bell }: { bell: BossBell }) {
  const early = clockText(bell.earlySeconds);
  const row = t('settings.alerts.event.bossDue');
  return (
    <span
      className="mob-bell"
      data-on={bell.on ? 'true' : 'false'}
      title={
        bell.on
          ? t('cards.reference.mob.bell.onTitle', { clock: early, row })
          : t('cards.reference.mob.bell.offTitle', { row })
      }
    >
      <Icon name="bell" />
      {bell.on
        ? t('cards.reference.mob.bell.on', { clock: early })
        : t('cards.reference.mob.bell.off')}
    </span>
  );
}
