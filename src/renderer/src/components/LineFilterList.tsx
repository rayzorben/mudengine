/**
 * The line filters, `filters:`, on the Global page: a row per filter in
 * `RoomNameList`'s idiom, its switch and name on one line and its two patterns
 * under them, with the reason under a row the client does not load. Read
 * through the one parser the client loads them with (`filterFaults`), so the
 * page and the file agree. See `mudengine-settings` › `parts/pages.md`.
 */
import AddButton from './AddButton';
import Icon from './Icon';
import ToggleChip from './ToggleChip';
import { t } from '../lib/i18n';
import { filterFaults, filterFaultText, type StatedFilter } from '@shared/filters';

export interface LineFilterListProps {
  rows: readonly StatedFilter[];
  onChange(rows: StatedFilter[]): void;
  /** Distinguishes the controls for the harnesses. */
  namePrefix: string;
}

const BLANK: StatedFilter = { name: '', enabled: true, line: '', above: '' };

export default function LineFilterList({ rows, onChange, namePrefix }: LineFilterListProps) {
  const update = (index: number, change: Partial<StatedFilter>): void =>
    onChange(rows.map((row, at) => (at === index ? { ...row, ...change } : row)));
  const faults = filterFaults(rows);

  return (
    <div className="settings-list">
      {rows.length > 0 && (
        <ul className="settings-steps settings-pairs settings-line-filters">
          {rows.map((row, index) => {
            const number = index + 1;
            const fault = faults.get(index);
            const name = `${namePrefix}-filter-${index}`;
            return (
              // Keyed by position, as the room names are: a row is edited in place.
              <li data-refused={fault !== undefined} key={index}>
                <div className="blessing-line">
                  <ToggleChip
                    checked={row.enabled}
                    label={t('settings.filters.enabled')}
                    name={`${name}-enabled`}
                    onChange={(enabled) => update(index, { enabled })}
                  />
                  <input
                    aria-label={t('settings.filters.nameAria', { number })}
                    name={`${name}-name`}
                    onChange={(event) => update(index, { name: event.target.value })}
                    placeholder={t('settings.filters.namePlaceholder')}
                    value={row.name}
                  />
                  <button
                    aria-label={t('settings.filters.removeAria', { number })}
                    className="quiet"
                    onClick={() => onChange(rows.filter((_, at) => at !== index))}
                    title={t('settings.filters.removeAria', { number })}
                    type="button"
                  >
                    <Icon name="close" />
                  </button>
                </div>
                <div className="blessing-line blessing-detail">
                  <input
                    aria-label={t('settings.filters.lineAria', { number })}
                    className="answer"
                    name={`${name}-line`}
                    onChange={(event) => update(index, { line: event.target.value })}
                    placeholder={t('settings.filters.linePlaceholder')}
                    spellCheck={false}
                    value={row.line}
                  />
                  <input
                    aria-label={t('settings.filters.aboveAria', { number })}
                    className="answer"
                    name={`${name}-above`}
                    onChange={(event) => update(index, { above: event.target.value })}
                    placeholder={t('settings.filters.abovePlaceholder')}
                    spellCheck={false}
                    value={row.above}
                  />
                </div>
                {fault !== undefined && (
                  <span className="pair-refusal">{filterFaultText(fault, t)}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <AddButton label={t('settings.filters.add')} onClick={() => onChange([...rows, BLANK])} />
    </div>
  );
}
