/**
 * Health over the last minute on the Self card, as steps, with Run and Rest
 * drawn across it. Empty until health has been read while the card is drawn.
 */
import { memo } from 'react';

import { useVitalTrace } from '../hooks/useVitalTrace';
import { t } from '../lib/i18n';
import { tuning } from '../lib/tuning';
import { tracePath } from '../lib/vitalTrace';

/** The trace's own box; the SVG stretches it to the card's width. */
const WIDTH = 300;
const HEIGHT = 30;

function HealthTrace({
  share,
  runBelow,
  restBelow
}: {
  /** Health as a share of its maximum; null while unknown. */
  share: number | null;
  runBelow: number | null;
  restBelow: number | null;
}) {
  const { samples, now } = useVitalTrace(share);
  const path = tracePath(samples, now, tuning().selfTraceMs, WIDTH, HEIGHT);
  const across = (at: number, tone: 'run' | 'rest') => {
    const y = (1 - at) * HEIGHT;
    return <line className="self-trace-mark" data-tone={tone} x1={0} x2={WIDTH} y1={y} y2={y} />;
  };
  return (
    <div className="self-trace">
      <span className="self-trace-label">{t('cards.self.trace')}</span>
      <svg
        aria-label={t('cards.self.trace')}
        preserveAspectRatio="none"
        role="img"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      >
        {restBelow !== null && across(restBelow, 'rest')}
        {runBelow !== null && across(runBelow, 'run')}
        {path !== null && <path className="self-trace-line" d={path} />}
      </svg>
    </div>
  );
}

export default memo(HealthTrace);
