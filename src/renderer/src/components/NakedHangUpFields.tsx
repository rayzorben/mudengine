/**
 * Hang Up If Naked and the margin it keeps above a stated charge (todo 118),
 * drawn in the Auto-Hangup fieldset by both settings forms, with the page's
 * own Hangup Penalty control after the margin, since the margin is read
 * against it. Outside the Auto-Hangup switch, because that switch does not
 * govern it.
 */
import type { ReactNode } from 'react';
import { CheckField, NumberField } from './FormField';
import { t } from '../lib/i18n';

export interface NakedHangUpFieldsProps {
  whenNaked: boolean;
  /** The margin as a percentage, as typed. */
  margin: string;
  onWhenNaked(value: boolean): void;
  onMargin(typed: string): void;
  namePrefix?: string;
  /** The page's Hangup Penalty control, drawn after the margin. */
  children: ReactNode;
}

export default function NakedHangUpFields({
  whenNaked,
  margin,
  onWhenNaked,
  onMargin,
  namePrefix = '',
  children
}: NakedHangUpFieldsProps): React.JSX.Element {
  return (
    <div className="settings-inline">
      <CheckField
        checked={whenNaked}
        hint={t('settings.health.hangUpNakedHint')}
        label={t('settings.health.hangUpNakedLabel')}
        name={`${namePrefix}hangup-naked`}
        setting="automation.safety.hangUp.whenNaked"
        onChange={onWhenNaked}
      />
      {whenNaked && (
        <NumberField
          hint={t('settings.health.hangUpNakedMarginHint')}
          label={t('settings.health.hangUpNakedMarginLabel')}
          name={`${namePrefix}hangup-naked-margin`}
          setting="automation.safety.hangUp.nakedMargin"
          onChange={onMargin}
          value={margin}
        />
      )}
      {children}
    </div>
  );
}
