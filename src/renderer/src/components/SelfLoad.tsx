/**
 * The Self card's encumbrance, under HP and mana at every size: the pack's
 * load bar (`PackLoad`), its figure and the server's word from medium, the key
 * from large. A dash until the server has printed the encumbrance line.
 */
import { memo, useMemo } from 'react';

import type { Inventory } from '@shared/character';
import { t } from '../lib/i18n';
import { cardLoad } from '../lib/packLoad';
import PackLoad from './PackLoad';

function SelfLoad({ inventory }: { inventory: Inventory }) {
  const load = useMemo(() => cardLoad(inventory), [inventory]);
  return (
    <div className="self-load">
      <span className="self-load-label">{t('cards.self.labels.encumbrance')}</span>
      {load === null ? (
        <span className="inert" title={t('game.pack.loadUnknown')}>
          —
        </span>
      ) : (
        <PackLoad load={load} />
      )}
    </div>
  );
}

export default memo(SelfLoad);
