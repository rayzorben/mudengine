/**
 * Your Alerts (`ui.alerts.rules`), one fieldset for the character form and the
 * options page: the note on how rows are checked, then the rows. The options
 * page is where a new character's alerts are copied from, so both pages draw
 * the same list (todo 02).
 */
import AlertList from './AlertList';
import { t } from '../lib/i18n';
import type { AlertRule } from '@shared/notifications';

export interface AlertsFieldsetProps {
  rules: readonly AlertRule[];
  /** Distinguishes the two forms' controls for the harnesses and for labels. */
  namePrefix: string;
  onChange(rules: AlertRule[]): void;
}

export default function AlertsFieldset(props: AlertsFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="alerts-rules">
      <legend>{t('settings.alerts.ruleLegend')}</legend>
      <p className="settings-note">{t('settings.alerts.ruleNote')}</p>
      <AlertList {...props} />
    </fieldset>
  );
}
