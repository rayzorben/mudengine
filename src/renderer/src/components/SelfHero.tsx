/**
 * The head of the Self card's sheet: the character's picture beside who it is
 * (class and race) and the three figures read at a glance, level, lives and
 * experience. The picture is the art server's drawing, else the bundled one
 * for the race and class, else the initial (`useCharacterPicture`). A press on
 * the drawing shows it whole, as the game view's panel does. Drawn at every
 * size, larger from large.
 */
import { memo } from 'react';

import EntityName, { type Inspect } from './EntityName';
import type { Progress } from '@shared/character';
import type { PortraitView } from '@shared/portrait';
import { useCharacterPicture } from '../hooks/useCharacterPicture';
import { useItemArt } from '../hooks/useItemArt';
import { t } from '../lib/i18n';
import { figure } from '../lib/stats';

function SelfHero({
  progress,
  race,
  className,
  title,
  portrait,
  onView,
  inspect
}: {
  progress: Progress;
  race: string | null;
  className: string | null;
  title: string;
  portrait: PortraitView;
  /** The drawn portrait pressed: shown whole over the window. */
  onView(): void;
  /** The class or race clicked: the realm's answer, as for anybody else's. */
  inspect?: Inspect;
}) {
  const { src, failed, drawn, initial } = useCharacterPicture(
    useItemArt(),
    portrait,
    race,
    className,
    title
  );
  const picture = src === null ? undefined : drawn ? 'drawn' : 'kind';
  const face = src === null ? initial : <img alt="" onError={failed} src={src} />;
  return (
    <div className="self-hero">
      {drawn ? (
        <button
          aria-label={t('game.sheet.portraitOpen')}
          className="self-portrait"
          data-picture={picture}
          onClick={onView}
          title={t('game.sheet.portraitOpen')}
          type="button"
        >
          {face}
        </button>
      ) : (
        <span aria-hidden="true" className="self-portrait" data-picture={picture}>
          {face}
        </span>
      )}
      <div className="self-hero-facts">
        <span className={`self-hero-who${className ? '' : ' inert'}`}>
          {className === null ? '—' : <EntityName inspect={inspect} name={className} />}
          {race && (
            <>
              {' · '}
              <EntityName inspect={inspect} name={race} />
            </>
          )}
        </span>
        <div className="self-hero-cells">
          <div className="stat-cell">
            <em>{t('cards.vitals.labels.level')}</em>
            <b className={progress.level === null ? 'inert' : undefined}>
              {figure(progress.level)}
            </b>
          </div>
          <div className="stat-cell">
            <em>{t('cards.self.labels.lives')}</em>
            <b className={progress.lives === null ? 'inert' : undefined}>
              {figure(progress.lives)}
              {progress.cp !== null ? ` / ${progress.cp}` : ''}
            </b>
          </div>
          {/* The one figure that runs to seven digits, so it takes what is left. */}
          <div className="stat-cell self-hero-exp">
            <em>{t('cards.self.labels.exp')}</em>
            <b className={progress.exp === null ? 'inert' : undefined}>{figure(progress.exp)}</b>
          </div>
        </div>
      </div>
    </div>
  );
}

export default memo(SelfHero);
