import { memo, useCallback, useId, useState } from 'react';

import { FindField } from './ListTools';
import { keepFocus } from '../lib/focus';
import type { HuntPlanStore } from '../lib/huntPlanStore';
import { t } from '../lib/i18n';
import { HUNT_SORTS, type HuntKind, type HuntSavedFilter, type HuntSort } from '@shared/huntSaved';

function sortWord(sort: HuntSort): string {
  switch (sort) {
    case 'active':
      return t('cards.hunting.sort.active');
    case 'best':
      return t('cards.hunting.sort.best');
    case 'exp':
      return t('cards.hunting.sort.exp');
    case 'out':
      return t('cards.hunting.sort.out');
    case 'in':
      return t('cards.hunting.sort.in');
    case 'rtk':
      return t('cards.hunting.sort.rtk');
    case 'lairs':
      return t('cards.hunting.sort.lairs');
    case 'rest':
      return t('cards.hunting.sort.rest');
    case 'name':
      return t('cards.hunting.sort.name');
    default: {
      const unhandled: never = sort;
      return String(unhandled);
    }
  }
}

function findWord(kind: HuntKind): string {
  switch (kind) {
    case 'loops':
      return t('cards.hunting.find.loops');
    case 'lairs':
      return t('cards.hunting.find.lairs');
    case 'singles':
      return t('cards.hunting.find.singles');
    default: {
      const unhandled: never = kind;
      return String(unhandled);
    }
  }
}

const isSort = (value: string): value is HuntSort => HUNT_SORTS.some((sort) => sort === value);

/** A whole number typed into a filter, or `empty` where the field holds none. */
const typed = (value: string, empty: number): number => {
  const n = Number(value);
  return value.trim() === '' || !Number.isFinite(n) || n < 0 ? empty : n;
};

export interface HuntFiltersProps {
  store: HuntPlanStore;
  kind: HuntKind;
  query: string;
  filter: HuntSavedFilter;
  sort: HuntSort;
  returnFocus?: () => void;
}

/**
 * The find field and, behind one control, the filters: the least exp an
 * hour, the most resting, the most hits lost a lair, whether spots behind a
 * level gate and spots that pay nothing are listed, and what lairs are sorted
 * by. The find query is the card's and is not kept; the filters are saved
 * with the characters.
 */
function HuntFilters({ store, kind, query, filter, sort, returnFocus }: HuntFiltersProps) {
  const [open, setOpen] = useState(false);
  const box = useId();
  const toggle = useCallback(() => setOpen((was) => !was), []);
  const find = useCallback((next: string) => store.setQuery(next), [store]);
  return (
    <div className="table-tools hunt-tools">
      <FindField label={findWord(kind)} onChange={find} query={query} returnFocus={returnFocus} />
      <button
        aria-controls={box}
        aria-expanded={open}
        className="chip pick"
        data-action="hunt-filters"
        onClick={toggle}
        onMouseDown={keepFocus}
        type="button"
      >
        {t('cards.hunting.filters.label')}
      </button>
      {open && (
        <div className="hunt-filters" id={box}>
          <label>
            {t('cards.hunting.filters.min')}
            <input
              inputMode="numeric"
              min={0}
              onChange={(event) => store.setFilter({ min: typed(event.target.value, 0) })}
              step={100}
              type="number"
              value={filter.min}
            />
            {t('cards.hunting.filters.minUnit')}
          </label>
          <label>
            {t('cards.hunting.filters.maxRest')}
            <input
              inputMode="numeric"
              max={100}
              min={0}
              onChange={(event) => store.setFilter({ maxRest: typed(event.target.value, 100) })}
              step={5}
              type="number"
              value={filter.maxRest}
            />
            %
          </label>
          <label>
            {t('cards.hunting.filters.maxLoss')}
            <input
              inputMode="numeric"
              max={100}
              min={5}
              onChange={(event) => store.setFilter({ maxLoss: typed(event.target.value, 100) })}
              step={5}
              type="number"
              value={filter.maxLoss}
            />
            %
          </label>
          <label>
            <input
              checked={filter.hideGated}
              onChange={(event) => store.setFilter({ hideGated: event.target.checked })}
              type="checkbox"
            />
            {t('cards.hunting.filters.hideGated')}
          </label>
          <label>
            <input
              checked={filter.hideUnsafe}
              onChange={(event) => store.setFilter({ hideUnsafe: event.target.checked })}
              type="checkbox"
            />
            {t('cards.hunting.filters.hideUnsafe')}
          </label>
          <label>
            {kind === 'singles'
              ? t('cards.hunting.filters.sortSingles')
              : t('cards.hunting.filters.sort')}
            <select
              onChange={(event) => {
                if (isSort(event.target.value)) store.setSort(event.target.value);
              }}
              value={sort}
            >
              {HUNT_SORTS.map((one) => (
                <option key={one} value={one}>
                  {sortWord(one)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </div>
  );
}

export default memo(HuntFilters);
