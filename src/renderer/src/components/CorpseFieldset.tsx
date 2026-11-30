/**
 * Recovering Your Corpse, the fieldset shell both pages draw last under Loot:
 * MegaMUD keeps Auto-Recover your own corpses on its Loot tab, so the death
 * switches sit with the rest of what a character picks up. Both pages put
 * `RecoverFields` in it; the character page adds the walk back's bounds.
 */
import { t } from '../lib/i18n';

export default function CorpseFieldset({
  children
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="loot-corpse">
      <legend>{t('settings.movement.corpseLegend')}</legend>
      {children}
    </fieldset>
  );
}
