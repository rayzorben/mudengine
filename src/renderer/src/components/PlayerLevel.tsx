/**
 * Somebody's level as a square before their name, tinted by how it compares
 * with this character's, with the on/off mark on its corner. An unknown level
 * is an empty dashed square, never a figure. The comparison is said in words
 * on hover and aloud, so the tint is never the only statement of it.
 * See `mudengine-ui` › `parts/tables.md`.
 */
import { memo } from 'react';

import { t } from '../lib/i18n';
import { levelAgainst, type LevelAgainst } from '../lib/players';
import { tuning } from '../lib/tuning';

import Dot from './viz/Dot';

function sentence(level: number | null, against: LevelAgainst | null, near: number): string {
  if (level === null) return t('cards.players.level.unknown');
  switch (against) {
    case null:
      return t('cards.players.level.known', { level });
    case 'above':
      return t('cards.players.level.above', { level });
    case 'near':
      return t('cards.players.level.near', { level, near });
    case 'below':
      return t('cards.players.level.below', { level });
    default: {
      const unhandled: never = against;
      return unhandled;
    }
  }
}

function PlayerLevel({
  level,
  own,
  online
}: {
  level: number | null;
  /** This character's own level, or null while the stat sheet has not said. */
  own: number | null;
  online: boolean;
}) {
  const near = tuning().playerLevelNear;
  const against = levelAgainst(level, own, near);
  const words = sentence(level, against, near);
  return (
    <span
      className="player-level"
      data-against={against ?? undefined}
      data-unknown={level === null ? 'true' : undefined}
    >
      <span aria-label={words} className="player-level-figure" role="img" title={words}>
        {level}
      </span>
      {/* On or not as a shape too, so the column reads at a glance. */}
      <Dot
        hollow={!online}
        label={online ? t('cards.players.online') : t('cards.players.facet.gone')}
        tone={online ? 'ok' : 'quiet'}
      />
    </span>
  );
}

export default memo(PlayerLevel);
