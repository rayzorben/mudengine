import { useState } from 'react';

import FormField from './FormField';

import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { MegamudSource } from '../lib/characterForm';
import { baseName } from '@shared/files';

export interface MegamudPickProps {
  picked: MegamudSource | null;
  onPick(picked: MegamudSource | null): void;
}

/**
 * From MegaMUD on a new character: a MegaMUD character file whose settings
 * are written into the character when it is created (`shared/megamudIni.ts`).
 * Read once here, to refuse a file that is not one and to offer the name
 * MegaMUD last saw; the write reads it again.
 */
export default function MegamudPick({ picked, onPick }: MegamudPickProps): React.JSX.Element {
  const [error, setError] = useState<string | null>(null);

  const choose = (): void => {
    setError(null);
    const api = window.mudengine;
    void (async () => {
      const file = await api.chooseMegamudFile();
      if (file === null) return;
      const offer = await api.megamudSettings(null, file);
      if (!offer.ok) return setError(offer.error);
      onPick({ file, name: offer.name });
    })().catch((reason: unknown) => setError(String(reason)));
  };

  return (
    <FormField
      hint={t('settings.profile.megamudHint')}
      label={t('settings.profile.megamudLabel')}
      name="megamud"
      wide
    >
      {({ describedBy }) => (
        <div className="settings-file">
          <output aria-describedby={describedBy}>
            {error ?? (picked === null ? t('settings.profile.megamudNone') : baseName(picked.file))}
          </output>
          <button className="quiet" onClick={choose} onMouseDown={keepFocus} type="button">
            {t('settings.profile.megamudChoose')}
          </button>
          {picked !== null && (
            <button
              className="quiet"
              onClick={() => onPick(null)}
              onMouseDown={keepFocus}
              type="button"
            >
              {t('settings.profile.megamudClear')}
            </button>
          )}
        </div>
      )}
    </FormField>
  );
}
