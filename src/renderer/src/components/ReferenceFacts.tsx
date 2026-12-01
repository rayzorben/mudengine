import { memo } from 'react';

import Kpi from './viz/Kpi';
import type { KpiTone } from './viz/tones';
import { useItemArt } from '../hooks/useItemArt';
import { t } from '../lib/i18n';
import { pictureOf } from '../lib/itemArt';
import { itemStrip, type StripNames } from '../lib/itemStrip';
import { meanText } from '../lib/figures';
import { mobDefence, mobHealth, type ReferenceEntry } from '../lib/reference';
import type { WorldMob } from '@shared/world';

/**
 * The few figures a monster or a spell is looked up for, set large as tiles
 * over the readout that states them in full: what a small card shows of the
 * thing, and the head of a larger one. An item has a strip of facts instead
 * (`itemStrip`), with its picture beside it where the art run drew one (from
 * the large size; always in the slide-out, which draws everything). A figure
 * the realm does not state is a quiet dash. Races and classes have neither.
 */
interface Figure {
  key: string;
  label: string;
  value: string | null;
  /** The figure's unit, under it so the figure is not clipped first. */
  unit?: string;
  tone?: KpiTone;
}

/**
 * The second row of a monster's tiles, each only where the world database
 * states it: its average damage a round, what it heals a tick, the chance it
 * follows, and experience for each hit point, the figure monsters are compared by.
 */
function mobSecondRow(mob: WorldMob): Figure[] {
  const row: Figure[] = [];
  if (mob.averageDamage !== undefined) {
    row.push({
      key: 'damage',
      label: t('cards.reference.mob.damageLabel'),
      value: String(Math.round(mob.averageDamage)),
      unit: t('cards.reference.mob.damageUnit')
    });
  }
  if (mob.regen !== undefined) {
    row.push({
      key: 'regen',
      label: t('cards.reference.mob.regenLabel'),
      value: String(mob.regen),
      unit: t('cards.reference.mob.regenUnit')
    });
  }
  if (mob.follows !== undefined) {
    row.push({
      key: 'follows',
      label: t('cards.reference.mob.followsLabel'),
      value: t('cards.reference.mob.followsFigure', { percent: mob.follows }),
      // Running one room from what always follows spends a move and changes nothing.
      ...(mob.follows >= 100 ? { tone: 'warn' as const } : {})
    });
  }
  if (mob.experience !== undefined && mob.hp > 0) {
    row.push({
      key: 'exp-per-hp',
      label: t('cards.reference.mob.expPerHpLabel'),
      // `hp` is the most the name's rows state, the end that flatters it least.
      value: meanText(mob.experience / mob.hp)
    });
  }
  return row;
}

function figures(entry: ReferenceEntry): Figure[] {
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
      },
      ...mobSecondRow(mob)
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
            <Kpi
              hint={each.unit}
              key={each.key}
              label={each.label}
              tone={each.tone}
              value={each.value}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default memo(ReferenceFacts);
