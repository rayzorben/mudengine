/**
 * The art server's drawing at full height beside the Self card's sheet, from
 * large (Ray's pick of mockup A, 2026-12-09). Once the living portrait's idle
 * loop is made (todo 20261209-1200-01) it plays over the picture, the film
 * still under it as its poster (`PortraitLoop`). A press shows it whole, as
 * the hero's small one does. With no drawing yet there is no column, and the
 * hero keeps its own picture.
 */
import { memo } from 'react';

import type { PortraitView } from '@shared/portrait';
import { useCardSize } from '../hooks/useCardSize';
import { t } from '../lib/i18n';
import PortraitLoop from './game/PortraitLoop';

function SelfFigure({
  portrait,
  name,
  onView
}: {
  portrait: PortraitView;
  /** Whose drawing, for its alt text. */
  name: string;
  /** The drawing pressed: shown whole over the window. */
  onView(): void;
}) {
  // Not built below large, so a hidden loop never plays.
  const large = useCardSize() === 'large';
  const { picture, loop } = portrait;
  if (!large || picture === null) return null;
  return (
    <button
      aria-label={t('game.sheet.portraitOpen')}
      className="self-figure"
      onClick={onView}
      title={t('game.sheet.portraitOpen')}
      type="button"
    >
      <img alt={name} draggable={false} src={picture} />
      {loop !== null && <PortraitLoop living={portrait} loop={loop} poster={picture} />}
    </button>
  );
}

export default memo(SelfFigure);
