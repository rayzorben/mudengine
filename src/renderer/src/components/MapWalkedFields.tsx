/**
 * The Map card's trail in its settings panel (Ray, 2026-12-31): on or off,
 * the minutes it fades over and its color. Each is stored only where it
 * differs from what ships; the last two are drawn while the trail is.
 */
import { useState } from 'react';

import type { CardSettings } from '../lib/cards';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { THEMES, type ThemeId } from '@shared/themes';
import { asWalkedMinutes, DEFAULT_WALKED_MINUTES, WALKED_MINUTES } from '@shared/walked';

export default function MapWalkedFields({
  value,
  theme,
  onChange
}: {
  value: CardSettings;
  /** The theme the card wears, whose marker the trail is drawn in until a color is picked (`--map-walked`). */
  theme: ThemeId;
  onChange(change: Partial<CardSettings>): void;
}) {
  const minutes = value.mapWalkedMinutes ?? DEFAULT_WALKED_MINUTES;
  // What is typed, kept while it is no number yet: an emptied field is on its way to one.
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <>
      <label className="card-settings-check" data-setting="mapWalked">
        <input
          checked={value.mapWalked ?? false}
          onChange={(event) => onChange({ mapWalked: event.target.checked ? true : undefined })}
          type="checkbox"
        />
        <span>{t('cards.settings.map.walked')}</span>
      </label>
      {value.mapWalked === true && (
        <>
          <label className="card-settings-field" data-setting="mapWalkedMinutes">
            <span>{t('cards.settings.map.walkedMinutes')}</span>
            <input
              max={WALKED_MINUTES.max}
              min={WALKED_MINUTES.min}
              onBlur={() => setTyped(null)}
              onChange={(event) => {
                setTyped(event.target.value);
                if (event.target.value === '') return;
                const next = asWalkedMinutes(Number(event.target.value));
                if (next === null) return;
                onChange({ mapWalkedMinutes: next === DEFAULT_WALKED_MINUTES ? undefined : next });
              }}
              type="number"
              value={typed ?? minutes}
            />
          </label>
          <p className="card-settings-legend">{t('cards.settings.map.walkedLoopHint')}</p>
          <div className="card-settings-field" data-setting="mapWalkedColor">
            <span>{t('cards.settings.map.walkedColor')}</span>
            <div className="card-settings-color">
              <input
                aria-label={t('cards.settings.map.walkedColor')}
                onChange={(event) => onChange({ mapWalkedColor: event.target.value })}
                type="color"
                value={value.mapWalkedColor ?? THEMES[theme].chrome.marker}
              />
              {value.mapWalkedColor !== undefined && (
                <button
                  className="chip pick"
                  onClick={() => onChange({ mapWalkedColor: undefined })}
                  onMouseDown={keepFocus}
                  type="button"
                >
                  {t('cards.settings.map.walkedColorTheme')}
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </>
  );
}
