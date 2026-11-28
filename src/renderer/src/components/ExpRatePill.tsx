import { memo, useEffect, useState } from 'react';

import type { CombatTally } from '@shared/tally';
import { t } from '../lib/i18n';
import { brief, rate, statsExpRate } from '../lib/rates';
import { tuning } from '../lib/tuning';

/**
 * A character's exp/hr on its portrait in the rail (user, 2026-11-28): the
 * Stats card's figure, written short. It owns its clock, like the status
 * rail's uptime, so the rail does not redraw once a second; the rate only
 * moves while the character is in the realm.
 */
function ExpRatePill({
  name,
  tally,
  baseline,
  ticking
}: {
  name: string;
  tally: CombatTally;
  baseline: CombatTally | null;
  ticking: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), tuning().clockTickMs);
    return () => window.clearInterval(timer);
  }, [ticking]);

  const perHour = statsExpRate(tally, baseline, now);
  return (
    <span
      className="exp-pill"
      data-known={perHour !== null}
      title={t('tabs.tab.expRateTooltip', { characterName: name, rate: rate(perHour) })}
    >
      {rate(perHour, brief)}
    </span>
  );
}

export default memo(ExpRatePill);
