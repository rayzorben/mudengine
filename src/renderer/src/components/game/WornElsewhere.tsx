/**
 * What is worn under a word no slot has, or past a slot's places
 * (`WornSlots.elsewhere`): named in a line under the slots, never dropped.
 */
import { memo } from 'react';

import type { CarriedItem } from '@shared/character';
import { t } from '../../lib/i18n';
import EntityName, { type Inspect } from '../EntityName';
import Sentence, { NameList } from '../Sentence';

function WornElsewhere({ items, inspect }: { items: readonly CarriedItem[]; inspect?: Inspect }) {
  if (items.length === 0) return null;
  return (
    <p className="gv-quiet gv-doll-elsewhere">
      <Sentence
        parts={{
          items: (
            <NameList
              draw={(item) => <EntityName inspect={inspect} name={item.name} />}
              items={items}
            />
          )
        }}
        text={t('game.sheet.elsewhere')}
      />
    </p>
  );
}

export default memo(WornElsewhere);
