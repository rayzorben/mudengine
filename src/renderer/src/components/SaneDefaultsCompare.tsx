import { useEffect, useState } from 'react';

import Icon from './Icon';
import SaneDefaultsDialog from './SaneDefaultsDialog';

import { compareSettings } from '../lib/comparedSettings';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { settingOf } from '../lib/sanePlaces';
import type { SaneOffer } from '@shared/saneDefaults';

export interface SaneDefaultsCompareProps {
  /** The character on the page; null while none is chosen, which draws no button. */
  session: string | null;
}

/** The settings heading is the panel's drag handle: a press here is this control's, not a drag. */
const keepOffTheHandle = (event: React.SyntheticEvent): void => event.stopPropagation();

/**
 * Compare Recommended Settings, in the settings heading while a character is
 * on the page (the user, 2026-11-30): asks main what the shipped tree would
 * change for this character's race, class and level (`Invoke.saneDefaults`)
 * and shows it; the ticked settings are written into the character's file,
 * which the form then reloads from.
 */
export default function SaneDefaultsCompare({
  session
}: SaneDefaultsCompareProps): React.JSX.Element | null {
  const [offer, setOffer] = useState<SaneOffer | null>(null);
  const [error, setError] = useState<string | null>(null);

  // While the dialog shows changes, the form behind it is drawn whole for the dialog to read.
  useEffect(() => {
    const changes = offer?.known === true ? offer.changes : [];
    compareSettings(changes.length > 0 ? changes.map((change) => settingOf(change.path)) : null);
    return () => compareSettings(null);
  }, [offer]);

  if (session === null) return null;

  const ask = (): void => {
    setError(null);
    window.mudengine
      .saneDefaults(session)
      .then(setOffer)
      .catch((reason: unknown) => setError(String(reason)));
  };
  const adopt = (paths: string[]): void => {
    window.mudengine
      .adoptSaneDefaults(session, paths)
      .then((refusal) => {
        setError(refusal);
        if (refusal === null) setOffer(null);
      })
      .catch((reason: unknown) => setError(String(reason)));
  };

  return (
    <span
      className="settings-compare-slot"
      onDoubleClick={keepOffTheHandle}
      onPointerDown={keepOffTheHandle}
    >
      {offer === null && error !== null && <span className="hint">{error}</span>}
      <button className="settings-compare" onClick={ask} onMouseDown={keepFocus} type="button">
        <Icon name="columns" />
        {t('saneDefaults.compare')}
      </button>
      {offer !== null && (
        <SaneDefaultsDialog
          error={error}
          offer={offer}
          onAdopt={adopt}
          onClose={() => setOffer(null)}
        />
      )}
    </span>
  );
}
