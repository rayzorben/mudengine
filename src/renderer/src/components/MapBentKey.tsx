/**
 * The legend's key for a bent corridor (`MapLink.bent`), which both map
 * styles draw the same way: two joined rooms the placement could not set
 * side by side, joined by a dotted line.
 */
import { t } from '../lib/i18n';

export function BentKey() {
  return (
    <span data-kind="bent">
      <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
        <g className="map-links">
          <line data-bent x1="-4.5" x2="4.5" y1="2.5" y2="-2.5" />
        </g>
      </svg>
      {t('cards.map.legendBent')}
    </span>
  );
}
