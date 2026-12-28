import SettingsCompareButton, { type Compared } from './SettingsCompareButton';

import { t } from '../lib/i18n';
import type { MegamudOffer } from '@shared/megamudIni';

/** What the file gave as the dialog draws it. */
const comparedOf = (character: string, file: string, offer: MegamudOffer): Compared => ({
  offer: offer.ok ? offer : { why: offer.error },
  words: {
    title:
      offer.ok && offer.name !== null
        ? t('megamud.title', { name: offer.name })
        : t('megamud.titleUnnamed'),
    nothing: t('megamud.nothing'),
    offeredIs: (value) => t('megamud.offeredIs', { value })
  },
  adopt: (paths) => window.mudengine.adoptMegamudSettings(character, file, paths)
});

/**
 * Import From MegaMUD, in the settings heading while a character is on the
 * page: picks a MegaMUD character file (`Chars/<name>.ini`), or a `PLAYERS.md`
 * by itself, and shows what it would change for this character
 * (`shared/megamudIni.ts`, `shared/megamudRemotes.ts`).
 */
export default function MegamudCompare({ session }: { session: string }): React.JSX.Element {
  const ask = async (): Promise<Compared | null> => {
    const file = await window.mudengine.chooseMegamudFile();
    if (file === null) return null;
    return comparedOf(session, file, await window.mudengine.megamudSettings(session, file));
  };
  return <SettingsCompareButton ask={ask} label={t('megamud.import')} name="megamud" />;
}
