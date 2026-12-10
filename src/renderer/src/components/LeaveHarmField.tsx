/**
 * Leave Rooms That Hurt (`automation.safety.leaveHarm.enabled`), in Health
 * beside Auto-Run on both pages: the step out of a room that takes health
 * every tick is a run the client takes unasked, out of a fight.
 */
import { CheckField } from './FormField';
import { t } from '../lib/i18n';

export interface LeaveHarmFieldProps {
  checked: boolean;
  onChange(checked: boolean): void;
  /** Put before the field's name, so the two pages' fields keep apart. */
  namePrefix: string;
}

export default function LeaveHarmField({
  checked,
  onChange,
  namePrefix
}: LeaveHarmFieldProps): React.JSX.Element {
  return (
    <CheckField
      checked={checked}
      hint={t('settings.health.leaveHarmHint')}
      label={t('settings.health.leaveHarmLabel')}
      name={`${namePrefix}leave-harm`}
      setting="automation.safety.leaveHarm.enabled"
      onChange={onChange}
    />
  );
}
