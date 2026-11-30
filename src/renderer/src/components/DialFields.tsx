import { CheckField, NumberField } from './FormField';
import { t } from '../lib/i18n';

/** Whether the client dials again by itself after a lost connection. */
export interface DialSwitches {
  autoReconnect: boolean;
  /** As typed; blank is the default, 0, which never stops dialling. */
  reconnectTries: string;
}

export interface DialFieldsProps {
  value: DialSwitches;
  onChange(patch: Partial<DialSwitches>): void;
}

/**
 * Reconnect Until Back In and its re-dials, one row of the Character section.
 * Connect on Start sits on the account's row; the login switches and the lives
 * that hold any login back are on Login (`LoginSwitchFields`).
 */
export default function DialFields({ value, onChange }: DialFieldsProps): React.JSX.Element {
  return (
    <div className="settings-inline">
      <CheckField
        checked={value.autoReconnect}
        hint={t('settings.profile.autoReconnectHint')}
        label={t('settings.profile.autoReconnectLabel')}
        name="auto-reconnect"
        setting="profile.autoReconnect"
        onChange={(checked) => onChange({ autoReconnect: checked })}
      />
      {value.autoReconnect && (
        <NumberField
          hint={t('settings.profile.reconnectTriesHint')}
          label={t('settings.profile.reconnectTriesLabel')}
          name="reconnect-tries"
          setting="profile.reconnectTries"
          onChange={(typed) => onChange({ reconnectTries: typed })}
          value={value.reconnectTries}
        />
      )}
    </div>
  );
}
