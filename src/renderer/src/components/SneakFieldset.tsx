/**
 * The Sneaking fieldset, one for the character form and the options page:
 * Auto-Sneak and the failed sneaks that stop it, as one row. Run Between
 * Rounds times a run out of a fight, so it is in Health beside Auto-Run
 * (`RunBetweenRoundsField`).
 */
import { CheckField } from './FormField';
import ChoiceFields from './ChoiceFields';
import { t } from '../lib/i18n';
import { movementChoices, type MovementChoices } from '@shared/walkChoices';

export interface SneakFieldsetProps {
  /** `automation.movement.sneak`. */
  sneak: boolean;
  onSneak(checked: boolean): void;
  /** How many failed sneaks in a row stop the asking (todo 118). */
  choices: MovementChoices;
  onChoice(patch: Partial<MovementChoices>): void;
  /** Put before each field's name, so the two pages' fields keep apart. */
  namePrefix: string;
}

export default function SneakFieldset({
  sneak,
  onSneak,
  choices,
  onChoice,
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
        <ChoiceFields
          bare
          namePrefix={namePrefix}
          onChange={onChoice}
          read={movementChoices}
          rows={[
            {
              field: 'sneakGiveUp',
              name: 'sneak-give-up',
              setting: 'automation.movement.sneakGiveUp',
              label: t('settings.movement.sneakGiveUp'),
              hint: t('settings.movement.sneakGiveUpHint')
            }
          ]}
          values={choices}
        />
      </div>
    </fieldset>
  );
}
