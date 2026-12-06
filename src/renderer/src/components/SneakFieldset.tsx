/**
 * The Sneaking fieldset, one for the character form and the options page:
 * Auto-Sneak on Move. Run Between Rounds times a run out of a fight, so it
 * is in Health beside Auto-Run (`RunBetweenRoundsField`).
 */
import { CheckField } from './FormField';
import { t } from '../lib/i18n';

export interface SneakFieldsetProps {
  /** `automation.movement.sneak`. */
  sneak: boolean;
  onSneak(checked: boolean): void;
  /** Put before the field's name, so the two pages' fields keep apart. */
  namePrefix: string;
}

export default function SneakFieldset({
  sneak,
  onSneak,
  namePrefix
}: SneakFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="movement-stealth">
      <legend>{t('settings.movement.stealthLegend')}</legend>
      <div className="settings-inline">
        <CheckField
          checked={sneak}
          hint={t('settings.movement.sneakHint')}
          label={t('settings.movement.sneak')}
          name={`${namePrefix}sneak`}
          setting="automation.movement.sneak"
          onChange={onSneak}
        />
      </div>
    </fieldset>
  );
}
