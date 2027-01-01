import { memo } from 'react';

import FaceTabs from './FaceTabs';
import { t } from '../lib/i18n';
import type { ItemFace } from '../lib/itemFaces';

/** Each face's word; a literal `t` call apiece, which is what the coverage test reads. */
const FACE_WORD: Record<ItemFace, () => string> = {
  stats: () => t('cards.reference.item.faces.stats'),
  get: () => t('cards.reference.item.faces.get'),
  seen: () => t('cards.reference.item.faces.seen'),
  auto: () => t('cards.reference.item.faces.auto')
};

/** The faces of an item's answer (`FaceTabs`); Get and Seen carry how many rows they list. */
function ItemFaceTabs({
  faces,
  face,
  counts,
  onFace
}: {
  faces: readonly ItemFace[];
  face: ItemFace;
  /** How many ways, and sightings, a face lists; none is drawn for zero. */
  counts: Partial<Record<ItemFace, number>>;
  onFace(face: ItemFace): void;
}) {
  return (
    <FaceTabs
      face={face}
      faces={faces.map((each) => ({
        id: each,
        label: FACE_WORD[each](),
        note: counts[each] ? <span className="item-face-count">{counts[each]}</span> : undefined
      }))}
      onFace={onFace}
    />
  );
}

export default memo(ItemFaceTabs);
