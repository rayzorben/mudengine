import { useState } from 'react';

import Icon from './Icon';
import { HalfSwitch, ThemePicks } from './ThemeSwatches';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { UseTheme } from '../lib/theme';
import type { UiStylePick } from '../lib/uiStyle';
import type { Appearance } from '@shared/themes';
import { UI_STYLE_LABEL, UI_STYLES } from '@shared/uiStyles';

export interface ThemePickerProps {
  themes: Pick<UseTheme, 'theme' | 'preference' | 'choose'>;
  look: UiStylePick;
  onClose(): void;
}

/**
 * The client's theme and style, chosen by looking (the user, 2026-11-15): a
 * panel at the top middle of the window with the Dark/Light switch, every
 * theme of that half, and the styles. A click wears the pick at once, and the
 * panel stays up for the next one.
 *
 * No scrim, since the client behind it is what is being looked at. It takes no
 * typed input, so it never takes the caret: the game is played while it is up,
 * and Escape is bound at the window. A pick is remembered as a palette pick is.
 * See `mudengine-ui` › *The visual language is Material + liquid glass*.
 */
export default function ThemePicker({ themes, look, onClose }: ThemePickerProps) {
  const [half, setHalf] = useState<Appearance>(themes.theme.appearance);
  const followsSystem = themes.preference === 'system';

  return (
    <div
      aria-label={t('themePicker.title')}
      className="surface theme-picker"
      data-theme-picker
      onMouseDown={keepFocus}
      role="dialog"
    >
      <header className="theme-picker-head">
        <span className="card-settings-head">{t('themePicker.title')}</span>
        <HalfSwitch half={half} onChange={setHalf} />
        <button className="quiet" onClick={onClose} title={t('themePicker.close')} type="button">
          <Icon name="close" />
        </button>
      </header>
      <div className="card-palettes" role="group">
        <ThemePicks
          chosen={followsSystem ? undefined : themes.theme.id}
          half={half}
          onPick={themes.choose}
        />
      </div>
      <button
        aria-pressed={followsSystem}
        className="palette-half theme-picker-system"
        data-active={followsSystem ? 'true' : undefined}
        onClick={() => themes.choose('system')}
        type="button"
      >
        {t('themePicker.system')}
      </button>
      <span className="card-settings-head">{t('themePicker.style')}</span>
      <div aria-label={t('themePicker.style')} className="style-picks" role="group">
        {UI_STYLES.map((id) => (
          <button
            aria-pressed={look.uiStyle === id}
            className="palette-half"
            data-active={look.uiStyle === id ? 'true' : undefined}
            data-style-pick={id}
            key={id}
            onClick={() => look.chooseUiStyle(id)}
            type="button"
          >
            {UI_STYLE_LABEL[id]}
          </button>
        ))}
      </div>
    </div>
  );
}
