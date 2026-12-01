import { memo } from 'react';

import Kpi from './viz/Kpi';
import { useItemArt } from '../hooks/useItemArt';
import { t } from '../lib/i18n';
import { pictureOf } from '../lib/itemArt';
import { itemStrip, type StripNames } from '../lib/itemStrip';
import { mobDefence, mobHealth, type ReferenceEntry } from '../lib/reference';

/**
 * The few figures a monster or a spell is looked up for, set large as tiles
 * over the readout that states them in full: what a small card shows of the
 * thing, and the head of a larger one. An item has a strip of facts instead
 * (`itemStrip`), with its picture beside it where the art run drew one (from
 * the large size; always in the slide-out, which draws everything). A figure
 * the realm does not state is a quiet dash. Races and classes have neither.
 */
function figures(
  entry: ReferenceEntry
): Array<{ key: string; label: string; value: string | null }> {
  if (entry.kind === 'mob') {
    const { mob } = entry;
    return [
      {
        key: 'hp',
        label: t('cards.player.detail.health'),
        value: mobHealth(mob)
      },
      {
        key: 'exp',
        label: t('cards.reference.race.expLabel'),
        value: mob.experience === undefined ? null : mob.experience.toLocaleString()
      },
      {
        key: 'ac',
        label: t('cards.reference.mob.defenceLabel'),
        value: mobDefence(mob)
      },
      {
        key: 'mr',
        label: t('cards.reference.mob.magicResistLabel'),
        value: mob.magicResist === undefined ? null : String(mob.magicResist)
      }
    ];
  }
  if (entry.kind === 'spell') {
    const { spell } = entry;
    return [
      {
        key: 'level',
        label: t('cards.vitals.labels.level'),
        value: spell.level === undefined ? null : String(spell.level)
      },
      {
        key: 'mana',
        label: t('cards.alerts.vitals.manaLabel'),
        value: spell.mana === undefined ? null : String(spell.mana)
      }
    ];
  }
  return [];
}

function ReferenceFacts({ entry, names }: { entry: ReferenceEntry; names: StripNames }) {
  const art = useItemArt();
  const shown = figures(entry);
  const strip = entry.kind === 'item' ? itemStrip(entry.item, entry.blocked, names, t) : [];
  const picture =
    entry.kind === 'item' && art !== null
      ? pictureOf(art, names.family, { name: entry.item.name, id: entry.item.id })
      : null;
  if (shown.length === 0 && strip.length === 0 && picture === null) return null;
  return (
    <div className="reference-facts">
      {picture === null ? null : (
        <img alt="" className="reference-art from-large" draggable={false} src={picture} />
      )}
      {entry.kind === 'item' ? (
        <div className="item-strip">
          {strip.map((fact) => (
            <span
              className="chip"
              data-failed={fact.failed === null ? undefined : 'true'}
              data-fact={fact.key}
              key={fact.key}
              title={fact.failed ?? undefined}
            >
              {fact.text}
            </span>
          ))}
        </div>
      ) : (
        <div className="kpis">
          {shown.map((each) => (
            <Kpi key={each.key} label={each.label} value={each.value} />
          ))}
        </div>
      )}
    </div>
  );
}

export default memo(ReferenceFacts);
