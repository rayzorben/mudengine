/**
 * The walk the player asked for: where it ends, how many steps of how many,
 * and Stop. Drawn while the route is on track (`movementOf`), so a party wait
 * or a fight on the way keeps it; a loop's legs are the loop card's.
 */
import { memo, type CSSProperties } from 'react';

import type { LoopProgress } from '@shared/loops';
import { movementOf } from '@shared/movement';
import type { WalkProgress } from '@shared/walk';
import { t } from '../../lib/i18n';
import { fraction } from '../../lib/phone';

export interface PhoneWalkCardProps {
  walk: WalkProgress;
  loop: LoopProgress;
  stop(): void;
}

function PhoneWalkCard({ walk, loop, stop }: PhoneWalkCardProps) {
  const movement = movementOf(walk, loop);
  if (movement.kind !== 'route' || !movement.onTrack) return null;
  const share = fraction(walk.done, walk.total);
  return (
    <section
      aria-label={t('phone.walk.aria')}
      className="phone-loop-card"
      style={{ '--phone-walked': share ?? 0 } as CSSProperties}
    >
      <div className="phone-loop-head">
        <span>
          <small>{t('phone.walk.walking')}</small>
          <b>{walk.destination ?? t('phone.walk.unnamed')}</b>
        </span>
        <button className="phone-danger" onClick={stop} type="button">
          {t('phone.stop')}
        </button>
      </div>
      <div aria-hidden="true" className="phone-walked" />
      <p className="phone-loop-figures">
        <span>{t('phone.walk.steps', { done: walk.done, total: walk.total })}</span>
      </p>
    </section>
  );
}

export default memo(PhoneWalkCard);
