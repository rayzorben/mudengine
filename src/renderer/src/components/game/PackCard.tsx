/**
 * One section of the pack (todo 20261018-2032-01): its colour, count and
 * weight, then a row per kind of item with its picture, a count and what the
 * row weighs.
 */
import { memo, useMemo } from 'react';

import type { CarriedItem, RealmFamily } from '@shared/character';
import { t } from '../../lib/i18n';
import { figure } from '../../lib/stats';
import { pictureOf, type ItemArtIndex } from '../../lib/itemArt';
import { rowWeight, stacked, weightOf, weightText, type PackGroup } from '../../lib/packGroups';
import EntityName, { type Inspect } from '../EntityName';
import ItemPicture from './ItemPicture';

/**
 * Where a worn item is worn, as the Inventory card says it: a word from the
 * realm file rather than the server is marked so, and a slot no listing has
 * named reads as in use.
 */
function WornSlot({ item }: { item: CarriedItem }) {
  if (item.slot === null)
    return (
      <span className="gv-pack-slot" title={t('cards.inventory.inUseTooltip')}>
        {t('cards.inventory.inUseStatus')}
      </span>
    );
  return item.slotSource === 'realm' ? (
    <span
      className="gv-pack-slot"
      data-inferred="true"
      title={t('cards.inventory.realmSlotTooltip')}
    >
      {item.slot}
    </span>
  ) : (
    <span className="gv-pack-slot">{item.slot}</span>
  );
}

function PackCard({
  group,
  label,
  items,
  art,
  realm,
  inspect
}: {
  group: PackGroup;
  label: string;
  items: readonly CarriedItem[];
  art: ItemArtIndex | null;
  realm: RealmFamily | null;
  inspect?: Inspect;
}) {
  const rows = useMemo(() => stacked(items), [items]);
  return (
    <section className="gv-pack-card" data-group={group}>
      <header>
        <i />
        <b>{label}</b>
        <span>
          {t('game.pack.groupMeta', {
            count: items.length,
            weight: weightText(weightOf(items))
          })}
        </span>
      </header>
      <div className="gv-pack-rows">
        {rows.map((item, i) => (
          <div className="gv-pack-row" key={`${item.name}/${i}`} title={item.name}>
            <span className="gv-pack-tile">
              <ItemPicture
                name={item.name}
                src={art === null ? null : pictureOf(art, realm, item)}
              />
            </span>
            <span className="gv-pack-name">
              <EntityName inspect={inspect} name={item.name} />
              {item.equipped && <WornSlot item={item} />}
            </span>
            {(item.count ?? 1) > 1 ? (
              <span className="gv-pack-count">×{item.count}</span>
            ) : (
              <span />
            )}
            <span className="gv-pack-weight">{figure(rowWeight(item))}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export default memo(PackCard);
