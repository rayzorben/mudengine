import Icon, { type IconName } from './Icon';
import { t } from '../lib/i18n';

/** Two chevrons where the experience pays for more than one level. */
export const levelChevron = (level: number, waiting: number): IconName =>
  waiting - level > 1 ? 'chevronsUp' : 'chevronUp';

/**
 * The level a character can train to, after its level on a side rail and after
 * its name across the top (user, 2026-12-14, mockup A). Drawn from the
 * experience the `level ready` alert reads (`levelWaiting`), so it goes when
 * the level moves; unread figures draw nothing.
 */
export default function LevelWaitingBadge({
  name,
  level,
  waiting
}: {
  name: string;
  level: number | null;
  waiting: number | null;
}) {
  if (waiting === null || level === null) return null;
  const label = t('tabs.tab.levelWaitingTooltip', { characterName: name, level: waiting });
  return (
    <span aria-label={label} className="level-waiting" role="img" title={label}>
      <Icon name={levelChevron(level, waiting)} />
      {waiting}
    </span>
  );
}
