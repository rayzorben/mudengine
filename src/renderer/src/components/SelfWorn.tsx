/**
 * What the character wears, on the Self card from large (Ray's pick of mockup
 * A, 2026-12-09): a tile per worn slot with the item's picture, its name and
 * the slot's word, grouped and tinted by the paper doll's body regions. The
 * drawing stands beside the sheet (`SelfFigure`), so no lines run to it.
 */
import { memo, useMemo } from 'react';

import type { Inventory, RealmFamily } from '@shared/character';
import { useItemArt } from '../hooks/useItemArt';
import { pictureOf } from '../lib/itemArt';
import { DOLL_REGIONS, DOLL_SLOTS } from '../lib/paperDoll';
import { slotStateOf, slotTitleOf, wornSlotsOf } from '../lib/wornSlots';
import EntityName, { type Inspect } from './EntityName';
import DollLegend from './game/DollLegend';
import ItemPicture from './game/ItemPicture';
import WornElsewhere from './game/WornElsewhere';

/** Every slot, head to feet by region, each region in `WORN_SLOT` order. */
const TILES = DOLL_REGIONS.flatMap((region) => DOLL_SLOTS.filter((slot) => slot.region === region));

function SelfWorn({
  inventory,
  realm,
  inspect
}: {
  inventory: Inventory;
  realm: RealmFamily | null;
  inspect?: Inspect;
}) {
  const art = useItemArt();
  const worn = useMemo(() => wornSlotsOf(inventory), [inventory]);
  return (
    <div className="self-worn">
      <DollLegend />
      <div className="self-worn-tiles">
        {TILES.map((slot) => {
          const item = worn?.bySlot.get(slot.id) ?? null;
          const state = slotStateOf(worn, item);
          return (
            <div
              className="self-worn-tile"
              data-region={slot.region}
              data-state={state}
              key={slot.id}
              title={slotTitleOf(slot.word, item)}
            >
              <span className="self-worn-picture">
                {item !== null && (
                  <ItemPicture
                    name={item.name}
                    src={art === null ? null : pictureOf(art, realm, item)}
                  />
                )}
                {state === 'unknown' && '?'}
              </span>
              <span className="self-worn-text">
                {item !== null && (
                  <EntityName className="self-worn-name" inspect={inspect} name={item.name} />
                )}
                {state === 'empty' && <span className="self-worn-name inert">—</span>}
                <small>{slot.word}</small>
              </span>
            </div>
          );
        })}
      </div>
      {worn !== null && <WornElsewhere inspect={inspect} items={worn.elsewhere} />}
    </div>
  );
}

export default memo(SelfWorn);
