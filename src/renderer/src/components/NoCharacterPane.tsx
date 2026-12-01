/**
 * The characters page with no form on it: what it says in the form's place.
 *
 * Until the list answers, how many characters there are is unknown, and the
 * page says it is reading. It said "No characters yet" for the 15.6s a
 * first open took on OCI (2026-11-30), with eight characters playing behind it.
 */
import { t } from '../lib/i18n';

interface NoCharacterPaneProps {
  /** How many characters the list holds; null until it has answered. */
  count: number | null;
  /** The list could not be read; the screen's own refusal says why. */
  failed: boolean;
}

export default function NoCharacterPane({ count, failed }: NoCharacterPaneProps) {
  return (
    <div className="settings-form empty">
      {count === null
        ? !failed && t('settings.characters.loading')
        : count === 0
          ? t('settings.characters.emptyNone')
          : t('settings.characters.emptyChoose')}
    </div>
  );
}
