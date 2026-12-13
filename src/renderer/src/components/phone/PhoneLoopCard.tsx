/**
 * The loop that is running: its name, which stop of how many, the stops as a
 * bar (done, the one now, the ones left), the exp an hour the Stats card
 * reads, and Stop. On Loops it carries the room's picture behind it. Nothing
 * is drawn while no loop runs.
 */
import { memo, type CSSProperties } from 'react';

import type { CombatTally } from '@shared/tally';
import type { LoopProgress } from '@shared/loops';
import { useNow } from '../../hooks/useNow';
import { t } from '../../lib/i18n';
import { rate, statsExpRate } from '../../lib/rates';

/** What the card is drawn from, which the shell holds for every page that draws it. */
export interface LoopFacts {
  progress: LoopProgress;
  tally: CombatTally;
  statsBase: CombatTally | null;
  stop(): void;
}

export interface PhoneLoopCardProps extends LoopFacts {
  /** The room's picture, or null to draw the card plain. */
  art: string | null;
}

function PhoneLoopCard({ progress, tally, statsBase, art, stop }: PhoneLoopCardProps) {
  const running = progress.status === 'running';
  // The rate falls between kills, when no push redraws the card.
  const now = useNow({ ticking: running });
  if (!running) return null;
  const perHour = statsExpRate(tally, statsBase, now);
  const stops = Math.max(1, progress.stops);
  return (
    <section
      aria-label={t('phone.loops.runningAria')}
      className="phone-loop-card"
      data-art={art === null ? undefined : 'true'}
      style={
        {
          '--phone-stops': stops,
          '--phone-done': Math.max(0, progress.stop - 1),
          ...(art === null ? {} : { backgroundImage: `url("${art}")` })
        } as CSSProperties
      }
    >
      <div className="phone-loop-head">
        <span>
          <small>{t('phone.loops.looping')}</small>
          <b>{progress.name ?? t('phone.loops.unnamed')}</b>
        </span>
        <button className="phone-danger" onClick={stop} type="button">
          {t('phone.stop')}
        </button>
      </div>
      <div aria-hidden="true" className="phone-stops" />
      <p className="phone-loop-figures">
        <span>
          {progress.stopName === null
            ? t('phone.loops.stop', { stop: progress.stop, stops: progress.stops })
            : t('phone.loops.stopAt', {
                stop: progress.stop,
                stops: progress.stops,
                name: progress.stopName
              })}
        </span>
        <span>{t('phone.loops.rate', { rate: rate(perHour) })}</span>
      </p>
    </section>
  );
}

export default memo(PhoneLoopCard);
