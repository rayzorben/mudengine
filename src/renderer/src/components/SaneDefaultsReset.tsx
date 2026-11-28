import { useState } from 'react';

import SaneDefaultsDialog from './SaneDefaultsDialog';

import { t } from '../lib/i18n';
import type { SaneOffer } from '@shared/saneDefaults';

export interface SaneDefaultsResetProps {
  /** The character on the page; null while none is chosen, which draws no button. */
  session: string | null;
  /** What the actions row already holds: the save state and the way back. */
  children: React.ReactNode;
}

/**
 * Reset to Sane Defaults, on the character page's actions row: asks main what
 * the shipped tree would change for this character's race, class and level
 * (`Invoke.saneDefaults`) and shows it; the ticked settings are written into
 * the character's file, which the form then reloads from.
 */
export default function SaneDefaultsReset({
  session,
  children
}: SaneDefaultsResetProps): React.JSX.Element {
  const [offer, setOffer] = useState<SaneOffer | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (session === null) return <>{children}</>;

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
    <>
      {children}
      <button className="quiet" onClick={ask} type="button">
        {t('saneDefaults.reset')}
      </button>
      {offer === null && error !== null && <span className="hint">{error}</span>}
      {offer !== null && (
        <SaneDefaultsDialog
          error={error}
          offer={offer}
          onAdopt={adopt}
          onClose={() => setOffer(null)}
        />
      )}
    </>
  );
}
