/**
 * Attacked by a Player (`automation.safety.pvp`), one fieldset for the
 * character form and the options page, under Health after Auto-Hangup: what
 * to do when a player opens on this character is a safety setting like
 * running, not chat. Each page turns a change back into its own draft.
 */
import { CheckField, SelectField } from './FormField';
import { t } from '../lib/i18n';
import { PVP_ACTIONS, type PvpAction, type PvpConfig } from '@shared/safety';

/**
 * What the dropdown shows for each stored action, in MegaMUD's PvP Action words
 * with run for flee; the options file keeps `none`, `retreat` and
 * `retreat-then-hangup`. One literal `t()` each for `i18n-coverage.test.ts`.
 */
const ACTION_WORD = {
  none: () => t('settings.health.pvpActions.none'),
  retreat: () => t('settings.health.pvpActions.retreat'),
  'retreat-then-hangup': () => t('settings.health.pvpActions.retreatThenHangup')
} as const satisfies Record<PvpAction, () => string>;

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
      {/* What to do about the fight comes first; telling the gang follows it. */}
      <div className="settings-inline">
        <SelectField
          hint={t('settings.health.pvpActionHint')}
          label={t('settings.health.pvpActionLabel')}
          name={`${namePrefix}pvp-action`}
          setting="automation.safety.pvp.action"
          onChange={(typed) =>
            onChange({ ...value, action: PVP_ACTIONS.find((action) => action === typed) ?? 'none' })
          }
          options={PVP_ACTIONS.map((action) => ({ value: action, label: ACTION_WORD[action]() }))}
          value={value.action}
        />
        <CheckField
          checked={value.notifyGang}
          hint={t('settings.health.pvpNotifyHint')}
          label={t('settings.health.pvpNotifyLabel')}
          name={`${namePrefix}pvp-notify`}
          setting="automation.safety.pvp.notifyGang"
          onChange={(notifyGang) => onChange({ ...value, notifyGang })}
        />
      </div>
    </fieldset>
  );
}
