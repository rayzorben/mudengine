import FormField, { SelectField, TextField } from './FormField';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { CharacterFields } from '../lib/characterForm';
import { PROFILE_ACCENTS } from '@shared/profiles';
import { isThemePreference, THEME_IDS, THEMES } from '@shared/themes';

type Look = Pick<CharacterFields, 'id' | 'name' | 'accent' | 'theme'>;

export interface LookFieldsProps {
  form: Look;
  patch(change: Partial<Look>): void;
  /** The name field, when it is the one the page opens focused on. */
  inputRef: React.RefObject<HTMLInputElement> | undefined;
}

/**
 * Name, Color and Theme, one row at the top of the Character section: how the
 * character's tab looks.
 */
export default function LookFields({ form, patch, inputRef }: LookFieldsProps): React.JSX.Element {
  return (
    <div className="settings-inline">
      <TextField
        inputRef={inputRef}
        label={t('settings.realms.nameLabel')}
        name="name"
        onChange={(value) => patch({ name: value })}
        placeholder={form.id || t('settings.profile.namePlaceholder')}
        value={form.name}
      />

      <FormField label={t('settings.profile.accentLabel')} name="accent">
        {() => (
          <div className="settings-accents">
            {PROFILE_ACCENTS.map((accent) => (
              <button
                aria-label={accent}
                className="accent-swatch"
                data-accent={accent}
                data-active={form.accent === accent ? 'true' : 'false'}
                key={accent}
                onClick={() => patch({ accent })}
                onMouseDown={keepFocus}
                type="button"
              />
            ))}
          </div>
        )}
      </FormField>

      {/* "As set in MudEngine" names the page a player changes it on; two
          tracks so it shows whole. */}
      <SelectField
        label={t('settings.profile.themeLabel')}
        name="theme"
        wide="pair"
        onChange={(value) => patch({ theme: isThemePreference(value) ? value : '' })}
        options={[
          { value: '', label: t('settings.profile.themeInherit') },
          { value: 'system', label: t('settings.profile.themeSystem') },
          ...THEME_IDS.map((id) => ({ value: id, label: THEMES[id].label }))
        ]}
        value={form.theme}
      />
    </div>
  );
}
