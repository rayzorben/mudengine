import CompareFace from './CompareFace';

import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { MegamudChoice } from '../lib/megamud';
import { baseName } from '@shared/files';

export interface MegamudPickProps extends MegamudChoice {
  /** Another footer action is under way. */
  busy: boolean;
  /** Runs the footer's work, reporting what it throws on the footer's line. */
  run(work: () => Promise<void>): void;
  /** One line in the footer: a refusal, or what was done. */
  report(problem: string | null, saved: string | null): void;
}

/**
 * Import From MegaMUD in the settings footer while a new character is on the
 * page (the user, 2026-12-06): a MegaMUD character file whose settings are
 * written into the character when it is created (`shared/megamudIni.ts`).
 * Drawn as the settings heading's Import From MegaMUD is for a character
 * that exists. Read once here, to refuse a file that is not one and to offer
 * the name MegaMUD last saw; the write reads it again.
 */
export default function MegamudPick({
  picked,
  onPick,
  busy,
  run,
  report
}: MegamudPickProps): React.JSX.Element {
  const choose = (): void =>
    run(async () => {
      const api = window.mudengine;
      const file = await api.chooseMegamudFile();
      if (file === null) return;
      const offer = await api.megamudSettings(null, file);
      if (!offer.ok) return report(offer.error, null);
      onPick({ file, name: offer.name });
      // Nothing is written yet, which the heading's button of the same name does at once.
      const chosen = t('settings.profile.megamudChosen', { file: baseName(file) });
      report(null, offer.note === null ? chosen : `${chosen} ${offer.note}`);
    });

  return (
    <>
      {picked !== null && (
        <>
          <output className="hint" data-megamud="file">
            {baseName(picked.file)}
          </output>
          <button
            className="quiet"
            data-megamud="clear"
            disabled={busy}
            onClick={() => onPick(null)}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('settings.profile.megamudClear')}
          </button>
        </>
      )}
      <CompareFace
        disabled={busy}
        label={t('megamud.import')}
        name="megamud"
        onClick={choose}
        title={t('settings.profile.megamudHint')}
      />
    </>
  );
}
