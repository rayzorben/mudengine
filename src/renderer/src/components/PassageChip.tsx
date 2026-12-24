/**
 * A passage the way in puts a timed spell on the character for: the chip says
 * to keep moving, that this way ends inside it, or that the walk is still
 * under it when the spell runs out, with what to wear in the tooltip.
 */
import type { RouteHazard } from '@shared/world';
import { corridorTitle } from '../lib/corridor';
import { t } from '../lib/i18n';

export default function PassageChip({
  hazard,
  corridor
}: {
  hazard: Pick<RouteHazard, 'spell' | 'rooms' | 'needs'>;
  corridor: NonNullable<RouteHazard['corridor']>;
}) {
  const at = { spellName: hazard.spell, roomCount: hazard.rooms };
  const items = hazard.needs.map((item) => item.name).join(', ');
  const wear = items.length === 0 ? '' : ` ${t('cards.route.corridorWear', { items })}`;
  const [tone, words] =
    corridor.outlasts === true
      ? ['bad', t('cards.route.corridorOutlasts', at)]
      : corridor.ends
        ? ['info', t('cards.route.corridor', at)]
        : ['warn', t('cards.route.corridorOpen', at)];
  return (
    <span className={`chip ${tone}`} title={`${corridorTitle(corridor)}${wear}`}>
      {words}
    </span>
  );
}
