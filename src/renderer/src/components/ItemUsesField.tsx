/**
 * Look at Charged Items (`automation.asks.itemUses`), drawn beside Bless From
 * an Item on both pages, since a charged item is only looked at before it is
 * used to bless. The setting stays in the asks block it is read from.
 */
import { CheckField } from './FormField';
import { t } from '../lib/i18n';
import type { AsksConfig } from '@shared/asks';

export interface ItemUsesFieldProps {
  asks: AsksConfig;
  onAsks(asks: AsksConfig): void;
  /** Put before the field's name, so the two pages' fields keep apart. */
  namePrefix: string;
}

export default function ItemUsesField({
  asks,
  onAsks,
  namePrefix
}: ItemUsesFieldProps): React.JSX.Element {
  return (
    <CheckField
      checked={asks.itemUses}
      hint={t('settings.asks.itemUsesHint')}
      label={t('settings.asks.itemUses')}
      name={`${namePrefix}asks-item-uses`}
      setting="automation.asks.itemUses"
      onChange={(itemUses) => onAsks({ ...asks, itemUses })}
    />
  );
}
