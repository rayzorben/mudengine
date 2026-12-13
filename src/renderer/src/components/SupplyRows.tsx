import AddButton from './AddButton';
import ChoiceFields, { type ChoiceRow } from './ChoiceFields';
import Icon from './Icon';
import { CheckField } from './FormField';
import ToggleChip from './ToggleChip';
import { withStashMark } from '@shared/supplies';
import { wholeOf } from '../lib/form';
import { t } from '../lib/i18n';
import {
  BOUGHT_ROW,
  SUPPLY_COUNT_MAX,
  supplyChoices,
  type SuppliesConfig,
  type SupplyChoices,
  type SupplyItem
} from '@shared/packConfig';

export interface SupplyRowsProps {
  supplies: SuppliesConfig;
  /** Prefix for every control name, as `CarrySections` hands it. */
  idPrefix: string;
  onChange(supplies: SuppliesConfig): void;
}

/** A typed count, bounded as `normalizeSupplies` bounds it. */
function count(typed: string): number {
  return Math.min(SUPPLY_COUNT_MAX, wholeOf(typed));
}

/** The copper drawn over a shortfall, and what a dearer counter is worth in steps (todo 118). */
function rows(): ReadonlyArray<ChoiceRow<keyof SupplyChoices>> {
  return [
    {
      field: 'cashBuffer',
      name: 'supplies-cash-buffer',
      setting: 'automation.supplies.cashBuffer',
      label: t('settings.movement.suppliesCashBuffer'),
      hint: t('settings.movement.suppliesCashBufferHint'),
      unit: 'copper'
    },
    {
      field: 'dearerSteps',
      name: 'supplies-dearer-steps',
      setting: 'automation.supplies.dearerSteps',
      label: t('settings.movement.suppliesDearerSteps'),
      hint: t('settings.movement.suppliesDearerStepsHint'),
      unit: 'steps'
    }
  ];
}

/**
 * Auto-Buy Supplies and the list it keeps, on the settings page (todo 118).
 *
 * The Self card's Supplies face and the item panel edit the same list with the
 * realm's shops beside each row; this is the list where a player looks for a
 * setting, one grid of columns under one heading. A row's shop is shown as the file
 * states it and chosen on the item panel, where the realm's counters are.
 */
export default function SupplyRows({ supplies, idPrefix, onChange }: SupplyRowsProps) {
  const { items } = supplies;
  const setItems = (next: SupplyItem[]): void => onChange({ ...supplies, items: next });
  const update = (index: number, change: Partial<SupplyItem>): void =>
    setItems(items.map((row, at) => (at === index ? { ...row, ...change } : row)));

  return (
    <fieldset className="settings-menus" data-fieldset="loot-supplies">
      <legend>{t('settings.movement.suppliesLegend')}</legend>
      {/* The switch and the two figures that matter only while it is on. */}
      <div className="settings-inline">
        <CheckField
          checked={supplies.enabled}
          hint={t('settings.movement.suppliesEnabledHint')}
          label={t('toolbar.supplies')}
          name={`${idPrefix}supplies-enabled`}
          setting="automation.supplies.enabled"
          onChange={(enabled) => onChange({ ...supplies, enabled })}
        />
        <ChoiceFields
          bare
          namePrefix={idPrefix}
          onChange={(next) => onChange({ ...supplies, ...next })}
          read={supplyChoices}
          rows={rows()}
          values={supplies}
        />
      </div>
      {/*
        One grid for every row, bought or picked up, so each column lines up
        down the list under one heading. A picked-up row has no minimum, and
        its cell stays empty rather than letting the row close up.
      */}
      {items.length > 0 && (
        <ul className="settings-steps settings-supplies" data-setting="automation.supplies.items">
          <li className="supply-heading" aria-hidden="true">
            <span>{t('settings.movement.suppliesColumnItem')}</span>
            <span>{t('settings.movement.suppliesColumnMin')}</span>
            <span>{t('settings.movement.suppliesColumnMax')}</span>
            <span>{t('settings.movement.suppliesColumnBuyAt')}</span>
            <span>{t('settings.movement.suppliesColumnOnce')}</span>
            <span />
          </li>
          {items.map((row, index) => (
            <li key={index}>
              <input
                aria-label={t('settings.movement.suppliesNameAria', { number: index + 1 })}
                name={`${idPrefix}supplies-${index}-name`}
                onChange={(event) => update(index, { name: event.target.value })}
                placeholder={t('settings.movement.suppliesNamePlaceholder')}
                value={row.name}
              />
              {row.buy ? (
                <input
                  aria-label={t('settings.movement.suppliesMinAria', { number: index + 1 })}
                  className="number"
                  inputMode="numeric"
                  name={`${idPrefix}supplies-${index}-min`}
                  onChange={(event) => update(index, { min: count(event.target.value) })}
                  value={row.min}
                />
              ) : (
                <span />
              )}
              <input
                aria-label={t('settings.movement.suppliesMaxAria', { number: index + 1 })}
                className="number"
                inputMode="numeric"
                name={`${idPrefix}supplies-${index}-max`}
                onChange={(event) => update(index, { max: count(event.target.value) })}
                value={row.max}
              />
              <span className="supply-buy">
                <ToggleChip
                  checked={row.buy}
                  label={t('cards.self.supplies.buy')}
                  name={`${idPrefix}supplies-${index}-buy`}
                  onChange={(buy) => update(index, { buy })}
                  title={t('cards.self.supplies.buyTooltip')}
                />
                <span className="supply-shop">
                  {!row.buy
                    ? t('cards.self.supplies.collectOnly')
                    : row.shop.length > 0
                      ? row.shop
                      : t('cards.self.supplies.noShop')}
                </span>
              </span>
              <ToggleChip
                checked={row.doneOnFound}
                label={t('cards.self.supplies.doneOnFound')}
                name={`${idPrefix}supplies-${index}-done`}
                onChange={(doneOnFound) => update(index, { doneOnFound })}
                title={t('cards.self.supplies.doneOnFoundTooltip')}
              />
              <ToggleChip
                checked={row.stash === true}
                label={t('cards.self.supplies.stash')}
                name={`${idPrefix}supplies-${index}-stash`}
                onChange={(on) =>
                  setItems(items.map((each, at) => (at === index ? withStashMark(each, on) : each)))
                }
                title={t('cards.self.supplies.stashTooltip')}
              />
              <button
                aria-label={t('cards.self.supplies.removeTooltip', { item: row.name })}
                className="quiet"
                onClick={() => setItems(items.filter((_, at) => at !== index))}
                title={t('cards.self.supplies.removeTooltip', { item: row.name })}
                type="button"
              >
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <AddButton
        label={t('settings.movement.suppliesAdd')}
        onClick={() =>
          setItems([...items, { name: '', min: 1, max: 1, shop: '', at: null, ...BOUGHT_ROW }])
        }
      />
    </fieldset>
  );
}
