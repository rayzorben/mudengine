/** A room spell on the way, at the panel's head: its name, how many rooms, and what it does (`Route.hazards`). */
import { hazardKindOf } from '@shared/hazardKind';
import type { RouteHazard } from '@shared/world';
import { hazardKindWords } from '../lib/hazardWords';
import { healthShareWords } from '../lib/healthShare';
import { t } from '../lib/i18n';

export function HazardChip({ hazard }: { hazard: RouteHazard }) {
  const kind = hazardKindOf(hazard);
  const words = kind === undefined ? null : hazardKindWords(kind);
  const spellName = hazard.spell;
  const rooms =
    hazard.rooms === 1
      ? t('cards.route.hazardRooms.one', { spellName })
      : t('cards.route.hazardRooms.many', { spellName, roomCount: hazard.rooms });
  const does = words?.head ?? (hazard.share === null ? null : healthShareWords(hazard.share));
  const wards = hazard.needsSpell.join(', ');
  return (
    <span
      className={words?.chip ?? 'chip bad'}
      title={wards === '' ? undefined : t('cards.route.hazardSpell', { spellList: wards })}
    >
      {does === null ? rooms : `${rooms} · ${does}`}
    </span>
  );
}
