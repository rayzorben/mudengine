/**
 * Run Between Rounds (`automation.movement.runBetweenRounds`), in Health beside
 * Auto-Run on both pages: it times a run out of a fight and the walk back to
 * the round, which is an Auto-Run decision (ui_cleanup 08). The setting stays
 * in the movement block, since the route takes the step.
 */
import { CheckField } from './FormField';
import { t } from '../lib/i18n';

export interface RunBetweenRoundsFieldProps {
  checked: boolean;
  onChange(checked: boolean): void;
  /** Put before the field's name, so the two pages' fields keep apart. */
  namePrefix: string;
}

export default function RunBetweenRoundsField({
  checked,
  onChange,
  namePrefix
}: RunBetweenRoundsFieldProps): React.JSX.Element {
  return (
    <CheckField
      checked={checked}
      hint={t('settings.movement.runBetweenRoundsHint')}
      label={t('settings.movement.runBetweenRounds')}
      name={`${namePrefix}run-between-rounds`}
      setting="automation.movement.runBetweenRounds"
      onChange={onChange}
    />
  );
}
