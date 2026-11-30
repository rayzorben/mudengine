import SettingsCompareButton, { type Compared } from './SettingsCompareButton';

import { t } from '../lib/i18n';
import type { SaneOffer } from '@shared/saneDefaults';

/** Why there is nothing to show, in words. */
function whyNot(why: Exclude<SaneOffer, { known: true }>['why']): string {
  switch (why) {
    case 'tree':
      return t('saneDefaults.noTree');
    case 'file':
      return t('saneDefaults.noFile');
    case 'sheet':
      return t('saneDefaults.noSheet');
    default: {
      const never: never = why;
      return never;
    }
  }
}

/** The tree's answer as the dialog draws it. */
const comparedOf = (session: string, offer: SaneOffer): Compared => ({
  offer: offer.known ? offer : { why: whyNot(offer.why) },
  words: {
    title: offer.known
      ? t('saneDefaults.title', {
          level: offer.level,
          race: offer.race,
          className: offer.className
        })
      : t('saneDefaults.titleUnknown'),
    nothing: t('saneDefaults.nothing'),
    offeredIs: (value) => t('saneDefaults.recommendedIs', { value })
  },
  adopt: (paths) => window.mudengine.adoptSaneDefaults(session, paths)
});

/**
 * Compare Recommended Settings, in the settings heading while a character is
 * on the page (the user, 2026-11-30): what the shipped tree would change for
 * this character's race, class and level (`Invoke.saneDefaults`).
 */
export default function SaneDefaultsCompare({ session }: { session: string }): React.JSX.Element {
  return (
    <SettingsCompareButton
      ask={() => window.mudengine.saneDefaults(session).then((offer) => comparedOf(session, offer))}
      label={t('saneDefaults.compare')}
      name="recommended"
    />
  );
}
