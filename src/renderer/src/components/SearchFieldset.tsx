/**
 * Searching, one fieldset for the character form and the options page, under
 * Movement after Doors: what a search finds is a way through, beside opening,
 * picking and bashing the other kinds of blocked exit. Searching every room
 * (`automation.search`) with its counts is one row, and searching where the
 * world data says an exit is hidden (`automation.movement.searchHidden`) the
 * row under it, so the two switches that send search read side by side.
 */
import { CheckField, NumberField } from './FormField';
import { t } from '../lib/i18n';
import { areaBounds, type SearchConfig } from '@shared/config';

export interface SearchFieldsetProps {
  search: SearchConfig;
  onChange(search: SearchConfig): void;
  /** `automation.movement.searchHidden`. */
  searchHidden: boolean;
  onSearchHidden(checked: boolean): void;
  /** Put before each field's name, so the two pages' fields keep apart. */
  idPrefix: string;
}

export default function SearchFieldset({
  search,
  onChange,
  searchHidden,
  onSearchHidden,
  idPrefix
}: SearchFieldsetProps): React.JSX.Element {
  const id = (suffix: string): string => `${idPrefix}${suffix}`;
  return (
    <fieldset className="settings-menus" data-fieldset="movement-search">
      <legend>{t('settings.movement.searchLegend')}</legend>
      <div className="settings-inline">
        <CheckField
          checked={search.enabled}
          hint={t('settings.movement.searchEnabledHint')}
          label={t('settings.movement.searchEnabledLabel')}
          name={id('search-enabled')}
          setting="automation.search.enabled"
          onChange={(value) => onChange({ ...search, enabled: value })}
        />
        <NumberField
          hint={t('settings.movement.searchTriesHint')}
          label={t('settings.movement.searchTriesLabel')}
          name={id('search-tries')}
          setting="automation.search.tries"
          onChange={(value) => onChange({ ...search, tries: Number.parseInt(value, 10) || 1 })}
          value={search.tries}
        />
        {/* Search the area's bounds (todo 118), read through the file's own reader. */}
        <NumberField
          hint={t('settings.movement.areaMaxStepsHint')}
          label={t('settings.movement.areaMaxSteps')}
          name={id('area-max-steps')}
          setting="automation.search.areaMaxSteps"
          onChange={(value) =>
            onChange({ ...search, ...areaBounds({ ...search, areaMaxSteps: value }) })
          }
          value={search.areaMaxSteps}
        />
        <NumberField
          hint={t('settings.movement.areaMaxSearchesHint')}
          label={t('settings.movement.areaMaxSearches')}
          name={id('area-max-searches')}
          setting="automation.search.areaMaxSearches"
          onChange={(value) =>
            onChange({ ...search, ...areaBounds({ ...search, areaMaxSearches: value }) })
          }
          value={search.areaMaxSearches}
        />
      </div>
      <CheckField
        checked={searchHidden}
        hint={t('settings.movement.searchHiddenHint')}
        label={t('settings.movement.searchHidden')}
        name={id('search-hidden')}
        setting="automation.movement.searchHidden"
        onChange={onSearchHidden}
      />
    </fieldset>
  );
}
