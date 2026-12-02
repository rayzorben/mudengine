import { memo } from 'react';

import FaceTabs from './FaceTabs';
import { t } from '../lib/i18n';
import type { ItemFace } from '../lib/itemFaces';

/** Each face's word; a literal `t` call apiece, which is what the coverage test reads. */
const FACE_WORD: Record<ItemFace, () => string> = {
  stats: () => t('cards.reference.item.faces.stats'),
  get: () => t('cards.reference.item.faces.get'),
  auto: () => t('cards.reference.item.faces.auto')
};

/** The faces of an item's answer (`FaceTabs`); the Get face carries how many ways it lists. */
function ItemFaceTabs({
  faces,
  face,
  ways,
  onFace
}: {
  faces: readonly ItemFace[];
  face: ItemFace;
  /** How many ways to get one the Get face lists; none is drawn for zero. */
  ways: number;
  onFace(face: ItemFace): void;
}) {
  return (
    <FaceTabs
      face={face}
      faces={faces.map((each) => ({
        id: each,
        label: FACE_WORD[each](),
        note:
          each === 'get' && ways > 0 ? <span className="item-face-count">{ways}</span> : undefined
      }))}
      onFace={onFace}
    />
  );
}

export default memo(ItemFaceTabs);
