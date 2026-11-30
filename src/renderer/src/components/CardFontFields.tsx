import { useState } from 'react';
import NameCombo from './NameCombo';
import type { CardSettings } from '../lib/cards';
import { t } from '../lib/i18n';
import {
  CP437_FALLBACK_FONT,
  DEFAULT_CONFIG,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  isFontSize,
  MONOSPACE_FALLBACKS
} from '@shared/config';
import { splitNames } from '@shared/values';

export interface CardFontFieldsProps {
  fontFamily: CardSettings['fontFamily'];
  fontSize: CardSettings['fontSize'];
  onChange(change: Pick<CardSettings, 'fontFamily' | 'fontSize'>): void;
}

/** The faces offered under the field: the shipped one, the CP437 face, then the ladder. */
const SUGGESTED_FACES: readonly string[] = [
  ...DEFAULT_CONFIG.ui.font.family,
  CP437_FALLBACK_FONT,
  ...MONOSPACE_FALLBACKS
];

/**
 * A card's own font and text size (Ray, 2026-11-29), in its gear popup.
 *
 * The family is typed as the settings screen's UI font is, a comma-separated
 * stack, with the shipped faces offered under it. Both fields keep what is
 * being typed locally and store only what parses, so `Lucida, ` or a `1` on
 * the way to `14` is not written back over the box. Empty follows `ui.font`,
 * and nothing is stored for it.
 */
export default function CardFontFields({ fontFamily, fontSize, onChange }: CardFontFieldsProps) {
  const [family, setFamily] = useState(fontFamily?.join(', ') ?? '');
  const [size, setSize] = useState(fontSize === undefined ? '' : String(fontSize));

  return (
    <>
      <div className="card-settings-field" data-setting="fontFamily">
        <span>{t('cards.settings.font.family')}</span>
        <NameCombo
          ariaLabel={t('cards.settings.font.family')}
          name="card-font-family"
          onChange={(value) => {
            setFamily(value);
            const names = splitNames(value);
            onChange({ fontFamily: names.length > 0 ? names : undefined });
          }}
          options={SUGGESTED_FACES}
          placeholder={t('cards.settings.font.followsClient')}
          value={family}
        />
      </div>
      <label className="card-settings-field" data-setting="fontSize">
        <span>{t('cards.settings.font.size')}</span>
        <input
          inputMode="numeric"
          max={FONT_SIZE_MAX}
          min={FONT_SIZE_MIN}
          onChange={(event) => {
            setSize(event.target.value);
            const px = Number(event.target.value);
            if (event.target.value.trim() === '') onChange({ fontSize: undefined });
            else if (isFontSize(px)) onChange({ fontSize: px });
          }}
          placeholder={t('cards.settings.font.followsClientSize')}
          type="number"
          value={size}
        />
      </label>
    </>
  );
}
