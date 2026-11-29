/**
 * Attacked by a Player (`automation.safety.pvp`), one fieldset for the
 * character form and the options page, under Health after Auto-Hangup: what
 * to do when a player opens on this character is a safety setting like
 * running, not chat. Each page turns a change back into its own draft.
 */
import { CheckField, SelectField } from './FormField';
import { t } from '../lib/i18n';
import { PVP_ACTIONS, type PvpConfig } from '@shared/safety';

export interface PvpFieldsetProps {
  value: PvpConfig;
  onChange(next: PvpConfig): void;
  /** Put before each field's name, so the two pages' fields keep apart. */
  namePrefix: string;
}

export default function PvpFieldset({
  value,
  onChange,
  namePrefix
}: PvpFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="health-pvp">
      <legend>{t('settings.health.pvpLegend')}</legend>
      <CheckField
        checked={value.notifyGang}
        hint={t('settings.health.pvpNotifyHint')}
        label={t('settings.health.pvpNotifyLabel')}
        name={`${namePrefix}pvp-notify`}
        setting="automation.safety.pvp.notifyGang"
        onChange={(notifyGang) => onChange({ ...value, notifyGang })}
      />
      <SelectField
        hint={t('settings.health.pvpActionHint')}
        label={t('settings.health.pvpActionLabel')}
        name={`${namePrefix}pvp-action`}
        setting="automation.safety.pvp.action"
        onChange={(typed) =>
          onChange({ ...value, action: PVP_ACTIONS.find((action) => action === typed) ?? 'none' })
        }
        options={PVP_ACTIONS.map((action) => ({ value: action, label: action }))}
        value={value.action}
      />
    </fieldset>
  );
}
