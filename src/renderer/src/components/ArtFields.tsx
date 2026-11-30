import { CheckField, TextField } from './FormField';
import { t } from '../lib/i18n';
import type { ArtConfig } from '@shared/artConfig';

export interface ArtFieldsProps {
  value: ArtConfig;
  onChange(patch: Partial<ArtConfig>): void;
}

/**
 * The art server's fieldset on the MudEngine page (todo 20261019-0931-01): the
 * switch for portraits, the switch for sending unknown room descriptions for
 * artwork (todo 20261020-2015-01) and the server's address. It is the client's
 * alone: no realm or character keeps a copy (ui_cleanup 15 moved it off Global).
 */
export default function ArtFields({ value, onChange }: ArtFieldsProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="portraits">
      <legend>{t('settings.global.art.legend')}</legend>
      <div className="settings-inline">
        <CheckField
          checked={value.enabled}
          hint={t('settings.global.art.enabledHint')}
          label={t('settings.global.art.enabled')}
          name="global-art-enabled"
          setting="art.enabled"
          onChange={(checked) => onChange({ enabled: checked })}
        />
        <CheckField
          checked={value.rooms}
          hint={t('settings.global.art.roomsHint')}
          label={t('settings.global.art.rooms')}
          name="global-art-rooms"
          setting="art.rooms"
          onChange={(checked) => onChange({ rooms: checked })}
        />
      </div>
      {(value.enabled || value.rooms) && (
        <TextField
          hint={t('settings.global.art.serverHint')}
          label={t('settings.global.art.server')}
          name="global-art-server"
          onChange={(server) => onChange({ server })}
          spellCheck={false}
          value={value.server}
          wide
        />
      )}
    </fieldset>
  );
}
