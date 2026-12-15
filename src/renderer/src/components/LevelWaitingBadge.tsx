import type { CharacterState } from '@shared/character';
import { levelWaiting } from '@shared/characterNotices';
import Icon from './Icon';
import { t } from '../lib/i18n';

/**
 * The level a character can train to, on its tab (user, 2026-12-14, mockup
 * A): on the circle's corner down a side, after the name across the top.
 * Drawn from the experience the `level ready` alert reads, so it goes when
 * the level moves; unread figures draw nothing. Two chevrons where the
 * experience pays for more than one level.
 */
function LevelWaitingBadge({
  name,
  progress
}: {
  name: string;
  progress: CharacterState['progress'];
}) {
  const waiting = levelWaiting(progress);
  if (waiting === null || progress.level === null) return null;
  const label = t('tabs.tab.levelWaitingTooltip', { characterName: name, level: waiting });
  return (
    <span aria-label={label} className="level-waiting" role="img" title={label}>
      <Icon name={waiting - progress.level > 1 ? 'chevronsUp' : 'chevronUp'} />
      {waiting}
    </span>
  );
}

/*
 * Not memoised: `progress` arrives as a new object with every push, and the
 * work is one lookup in the experience table.
 */
export default LevelWaitingBadge;
