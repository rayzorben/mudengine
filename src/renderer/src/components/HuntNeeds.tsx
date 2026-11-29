import { memo, useCallback } from 'react';

import EntityName, { type Inspect } from './EntityName';
import { keepFocus } from '../lib/focus';
import type { GearCheck } from '../lib/huntGearChecks';
import { changeCount } from '../lib/huntNeeds';
import type { HuntPlanStore } from '../lib/huntPlanStore';
import { activeGear, withSet, type HuntRated } from '../lib/huntRated';
import { spotTitle, type SpotRow } from '../lib/huntRows';
import { fmt, itemSummary, reasonText, slotWord } from '../lib/huntWords';
import { t } from '../lib/i18n';
import { index, isLairGroup, type HuntData } from '@shared/huntData';

export interface HuntNeedsProps {
  store: HuntPlanStore;
  data: HuntData;
  rated: HuntRated;
  row: SpotRow;
  check: GearCheck | undefined;
  /** An item's name clicked: the realm's answer about it, which says where it comes from. */
  inspect?: Inspect;
}

/**
 * The gear a spot needs past what is worn: each slot to change, what comes
 * off and what goes on, and what the change is worth an hour there. The
 * search is main's and takes a while, so what a quick search found is shown
 * while the full one runs. The changes can be kept as a gear set.
 */
function HuntNeeds({ store, data, rated, row, check, inspect }: HuntNeedsProps) {
  const spot = spotTitle(row);
  const needs = check?.needs ?? null;
  const keep = useCallback(() => {
    if (needs === null) return;
    store.editRated((record) =>
      withSet(record, t('cards.hunting.sets.bestAt', { spot }), needs.gear)
    );
  }, [store, needs, spot]);
  const heading = (
    <h3>
      {row.kind === 'loop'
        ? t('cards.hunting.needs.headingLoop')
        : isLairGroup(row.lair)
          ? t('cards.hunting.needs.headingLair')
          : t('cards.hunting.needs.headingRoom')}
    </h3>
  );
  if (check === undefined || (needs === null && !check.failed)) {
    return (
      <section className="hunt-needs">
        {heading}
        <p className="quiet-note" data-needs="checking">
          {t('cards.hunting.needs.checking')}
        </p>
      </section>
    );
  }
  if (needs === null) {
    return (
      <section className="hunt-needs">
        {heading}
        <p className="hunt-stop">{t('cards.hunting.needs.failed')}</p>
      </section>
    );
  }
  const set = (rated.sets[rated.active] ?? rated.sets[0]).name;
  const worn = activeGear(rated);
  const items = index(data).item;
  const count = changeCount(needs);
  return (
    <section className="hunt-needs" data-needs={count === 0 ? 'none' : 'changes'}>
      {heading}
      {count === 0 ? (
        <p>
          {row.exp > 0
            ? t('cards.hunting.needs.nothing', { name: rated.name, set })
            : t('cards.hunting.needs.hopeless', { name: rated.name })}
        </p>
      ) : (
        <>
          {needs.changes.map((change) =>
            change.slots.map((slot, at) => {
              const from = items.get(worn[slot] ?? 0);
              const to = items.get(needs.gear[slot] ?? 0);
              return (
                <div className="hunt-need" key={slot}>
                  <em>{slotWord(slot)}</em>
                  <span>
                    {from === undefined
                      ? t('cards.hunting.needs.nothingWorn')
                      : t('cards.hunting.needs.takeOff', { item: from.name })}
                  </span>
                  {to === undefined ? (
                    <b>{t('cards.hunting.needs.leaveEmpty')}</b>
                  ) : (
                    <b>
                      {t('cards.hunting.needs.wear')}{' '}
                      <EntityName inspect={inspect} name={to.name} />
                    </b>
                  )}
                  {to !== undefined && <small>{itemSummary(to)}</small>}
                  {at === 0 && (
                    <small>
                      {change.slots.length > 1
                        ? t('cards.hunting.needs.worthPair', {
                            exp: fmt(Math.max(0, change.worth))
                          })
                        : t('cards.hunting.needs.worth', { exp: fmt(Math.max(0, change.worth)) })}
                    </small>
                  )}
                </div>
              );
            })
          )}
          <p className="quiet-note">{t('cards.hunting.needs.threshold')}</p>
          <p>
            {needs.base.exp > 0
              ? t('cards.hunting.needs.without', { exp: fmt(needs.base.exp) })
              : t('cards.hunting.needs.withoutNothing', {
                  reason: reasonText(needs.base.reason, undefined)
                })}
          </p>
          <button
            className="quiet"
            data-action="hunt-keep-set"
            onClick={keep}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('cards.hunting.needs.keep')}
          </button>
        </>
      )}
      {check.checking && <p className="quiet-note">{t('cards.hunting.needs.further')}</p>}
    </section>
  );
}

export default memo(HuntNeeds);
