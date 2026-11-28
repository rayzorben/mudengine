import { memo, useCallback, type ChangeEvent, type MouseEvent } from 'react';

import { keepFocus } from '../lib/focus';
import type { HuntPlanStore } from '../lib/huntPlanStore';
import { othersOf, SELF_ID } from '../lib/huntRated';
import type { HuntView } from '../lib/huntView';
import { whoLine } from '../lib/huntWords';
import { UNKNOWN } from '@shared/template';
import { t } from '../lib/i18n';

/** The picker's value for "Add a character", which is no saved character's id. */
const ADD = '+';

export interface HuntRatedForProps {
  store: HuntPlanStore;
  view: HuntView;
  /** Whether the sheet and gear panel is open for this card. */
  sheetOpen: boolean;
  /** The chip pressed, or a character added, whose paste dialog opens with the panel. */
  onSheet(control: HTMLElement, paste: boolean): void;
  returnFocus?: () => void;
}

/**
 * Who the card rates: the character on the tab first, then the saved ones,
 * then a way to add one. The chip beside it opens that character's sheet and
 * gear. While a saved character is rated, a line says so and offers the way
 * back, since nothing on the card then acts for the character on the tab.
 */
function HuntRatedFor({ store, view, sheetOpen, onSheet, returnFocus }: HuntRatedForProps) {
  const { rated, data, state } = view;
  const self = state.realm?.self?.name ?? state.selfName;
  const others = othersOf(state.saved, self);
  const pick = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      const { value } = event.target;
      if (value === ADD) {
        // The select is what the new character's panel hangs off, measured before the card redraws.
        if (store.addCharacter() !== null) onSheet(event.target, true);
      } else store.rate(value);
      returnFocus?.();
    },
    [store, onSheet, returnFocus]
  );
  const openSheet = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => onSheet(event.currentTarget, false),
    [onSheet]
  );
  const back = useCallback(() => store.rate(SELF_ID), [store]);
  const who = data !== null && rated.char !== null ? whoLine(data, rated.char) : null;
  const chip =
    who === null ? t('cards.hunting.rated.chipUnread') : t('cards.hunting.rated.chip', { who });
  return (
    <>
      <div className="hunt-rated">
        <label>
          <span>{t('cards.hunting.rated.label')}</span>
          <select
            data-field="hunt-rated"
            onChange={pick}
            value={view.other ? state.ratedId : SELF_ID}
          >
            <option value={SELF_ID}>
              {t('cards.hunting.rated.self', { name: self ?? UNKNOWN })}
            </option>
            <optgroup label={t('cards.hunting.rated.others')}>
              {others.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.guessed
                    ? t('cards.hunting.rated.blank', { name: one.name })
                    : t('cards.hunting.rated.saved', { name: one.name, level: one.char.level })}
                </option>
              ))}
              <option value={ADD}>{t('cards.hunting.rated.add')}</option>
            </optgroup>
          </select>
        </label>
        <button
          aria-expanded={sheetOpen}
          className="hunt-chip"
          data-action="hunt-sheet"
          data-opens
          onClick={openSheet}
          onMouseDown={keepFocus}
          title={chip}
          type="button"
        >
          {chip}
        </button>
      </div>
      {view.other && (
        <div className="hunt-other">
          <span>{t('cards.hunting.rated.other', { name: rated.name, self: self ?? UNKNOWN })}</span>
          <button className="quiet" onClick={back} onMouseDown={keepFocus} type="button">
            {t('cards.hunting.rated.back', { self: self ?? UNKNOWN })}
          </button>
        </div>
      )}
    </>
  );
}

export default memo(HuntRatedFor);
