import { memo } from 'react';

import { paceBehind, pacePercent, paceShortfall, type ExpPace } from '@shared/expPace';
import type { CombatTally } from '@shared/tally';
import Icon from './Icon';
import { useNow } from '../hooks/useNow';
import { t } from '../lib/i18n';
import { brief, rate, statsExpRate } from '../lib/rates';

/**
 * A character's exp/hr on its portrait in the rail (user, 2026-11-28): the
 * Stats card's figure, written short. It owns its clock, like the status
 * rail's uptime, so the rail does not redraw once a second; the rate only
 * moves while the character is in the realm.
 *
 * Red when the exp falls behind its usual pace (user, 2026-12-15, mockup A),
 * solid with none at all: then it shows how far under the usual it is, since a
 * figure beside a down arrow reads as the drop (user, 2026-12-25), and the
 * tooltip has the rate itself.
 *
 * Off the realm it says so (user, 2026-12-18): a disconnected character
 * earns nothing, and the last rate on its circle read as still earning. The
 * rate it had stays in the tooltip.
 */
function ExpRatePill({
  name,
  tally,
  baseline,
  ticking,
  pace,
  down
}: {
  name: string;
  tally: CombatTally;
  baseline: CombatTally | null;
  ticking: boolean;
  pace: ExpPace;
  /** No socket open or opening (`connectionDown`). */
  down: boolean;
}) {
  const now = useNow({ ticking });

  if (down) {
    return (
      <span
        className="exp-pill"
        data-known="true"
        data-down="true"
        title={t('tabs.tab.expDownTooltip', {
          characterName: name,
          rate: rate(statsExpRate(tally, baseline, now))
        })}
      >
        <Icon name="unplug" />
        {t('tabs.tab.markOffline')}
      </span>
    );
  }

  if (paceBehind(pace)) {
    return (
      <span
        className="exp-pill"
        data-known="true"
        data-pace={pace.kind}
        title={t('tabs.tab.expBehindTooltip', {
          characterName: name,
          down: rate(paceShortfall(pace), brief),
          rate: rate(pace.rate, brief),
          minutes: Math.round(pace.windowMs / 60_000),
          percent: pacePercent(pace),
          normal: rate(pace.normal, brief)
        })}
      >
        <Icon name={pace.kind === 'none' ? 'minus' : 'chevronDown'} />
        {/* Without `/hr`, which the tooltip says: the chevron took its room in the hidden column. */}
        {brief(paceShortfall(pace))}
      </span>
    );
  }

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
