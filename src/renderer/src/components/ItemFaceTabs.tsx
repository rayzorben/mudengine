import { memo } from 'react';

import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { ItemFace } from '../lib/itemFaces';

/** Each face's word; a literal `t` call apiece, which is what the coverage test reads. */
const FACE_WORD: Record<ItemFace, () => string> = {
  stats: () => t('cards.reference.item.faces.stats'),
  get: () => t('cards.reference.item.faces.get'),
  auto: () => t('cards.reference.item.faces.auto')
};

/**
 * The faces of an item's answer as a row of pills, the Player flyout's
 * register: one is tonal, and the Get face carries how many ways it lists.
 */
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
    <div className="crumbs item-faces" role="tablist">
      {faces.map((each) => (
        <button
          aria-selected={face === each}
          className="crumb"
          data-active={face === each ? 'true' : 'false'}
          data-tab={each}
          key={each}
          onClick={() => onFace(each)}
          onMouseDown={keepFocus}
          role="tab"
          type="button"
        >
          {FACE_WORD[each]()}
          {each === 'get' && ways > 0 && <span className="item-face-count">{ways}</span>}
        </button>
      ))}
    </div>
  );
}

export default memo(ItemFaceTabs);
