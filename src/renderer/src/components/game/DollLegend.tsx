/**
 * The paper doll's five body regions as a key, each in its region's colour:
 * the game view's doll and the Self card's worn tiles both wear it.
 */
import { memo } from 'react';

import { t } from '../../lib/i18n';
import { DOLL_REGIONS, type DollRegion } from '../../lib/paperDoll';

const REGION_LABEL: Record<DollRegion, string> = {
  head: t('game.sheet.region.head'),
  torso: t('game.sheet.region.torso'),
  arms: t('game.sheet.region.arms'),
  held: t('game.sheet.region.held'),
  lower: t('game.sheet.region.lower')
};

function DollLegend() {
  return (
    <div className="gv-doll-legend">
      {DOLL_REGIONS.map((region) => (
        <span data-region={region} key={region}>
          <i />
          {REGION_LABEL[region]}
        </span>
      ))}
    </div>
  );
}

export default memo(DollLegend);
