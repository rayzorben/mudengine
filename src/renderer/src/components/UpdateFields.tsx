import { CheckField, SelectField } from './FormField';
import UpdateCheck from './UpdateCheck';
import { t } from '../lib/i18n';
import { channelLabel } from '../lib/update';
import { UPDATE_CHANNELS } from '@shared/update';
import type { UpdatesConfig } from '@shared/updateConfig';

export interface UpdateFieldsProps {
  value: UpdatesConfig;
  onChange(patch: Partial<UpdatesConfig>): void;
}

const CHANNEL_OPTIONS = UPDATE_CHANNELS.map((channel) => ({
  value: channel,
  label: channelLabel(channel)
}));

/**
 * The Updates fieldset on the MudEngine page: the channel the client updates
 * itself from, and whether a downloaded build is used at the next start
 * without being chosen. Like the art server's, no realm or character copies it.
 */
export default function UpdateFields({ value, onChange }: UpdateFieldsProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="updates">
      <legend>{t('settings.client.updates.legend')}</legend>
      <div className="settings-inline">
        <SelectField
          hint={t('settings.client.updates.channelHint')}
          label={t('settings.client.updates.channel')}
          name="client-updates-channel"
          onChange={(picked) => {
            const channel = UPDATE_CHANNELS.find((each) => each === picked);
            if (channel !== undefined) onChange({ channel });
          }}
          options={CHANNEL_OPTIONS}
          value={value.channel}
        />
        <CheckField
          checked={value.always}
          hint={t('settings.client.updates.alwaysHint')}
          label={t('settings.client.updates.always')}
          name="client-updates-always"
          onChange={(always) => onChange({ always })}
        />
      </div>
      <UpdateCheck />
    </fieldset>
  );
}
