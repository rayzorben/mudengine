import { useState } from 'react';

import { CheckField, NumberField, PasswordField } from './FormField';
import Icon from './Icon';
import { useApiStatus } from '../hooks/useApiStatus';
import { writeClipboard } from '../lib/clipboard';
import { t } from '../lib/i18n';
import type { ApiSwitches } from '@shared/apiConfig';
import { port as asPort } from '@shared/drafts';

export interface ApiFieldsProps {
  value: ApiSwitches;
  onChange(patch: Partial<ApiSwitches>): void;
}

/** A line to copy, in the console's face, with the button that copies it. */
function CopyLine({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="api-line">
      <code>{text}</code>
      <button
        aria-label={t('settings.client.api.copy')}
        className="quiet"
        onClick={() => void writeClipboard(text)}
        title={t('settings.client.api.copy')}
        type="button"
      >
        <Icon name="copy" />
      </button>
    </div>
  );
}

/**
 * The password, set by a press of its own: the page saves as it is typed in,
 * and a password half typed must not become the password. Main keeps it; the
 * page is told only whether one is set.
 */
function ApiPassword({ isSet, told }: { isSet: boolean; told: boolean }): React.JSX.Element {
  const [typed, setTyped] = useState('');
  const [refusal, setRefusal] = useState<string | null>(null);
  const set = (): void => {
    void window.mudengine.setApiPassword(typed).then((refused) => {
      setRefusal(refused);
      if (refused === null) setTyped('');
    });
  };
  return (
    <>
      <div className="api-password">
        <PasswordField
          hint={t('settings.client.api.passwordHint')}
          label={t('settings.client.api.password')}
          name="client-api-password"
          onChange={setTyped}
          value={typed}
        />
        <button data-api-set-password disabled={typed.length === 0} onClick={set} type="button">
          {t('settings.client.api.setPassword')}
        </button>
      </div>
      {refusal !== null ? (
        <p className="settings-warn" data-api-password>
          {refusal}
        </p>
      ) : (
        // While it is on with none, the line under this one already says so.
        (isSet || !told) && (
          <p className="settings-note" data-api-password>
            {isSet
              ? t('settings.client.api.passwordIsSet')
              : t('settings.client.api.passwordNotSet')}
          </p>
        )
      )}
    </>
  );
}

/**
 * The Control API fieldset on the MudEngine page: the switch, whether other
 * machines are answered, the port and the password the player chooses, then
 * where it is listening, each address with a command to try. Like the art
 * server's, no realm or character copies it.
 */
export default function ApiFields({ value, onChange }: ApiFieldsProps): React.JSX.Element {
  const status = useApiStatus();
  return (
    <fieldset className="settings-menus" data-fieldset="api">
      <legend>{t('settings.client.api.legend')}</legend>
      <p className="settings-note">{t('settings.client.api.note')}</p>
      <p className="settings-warn">{t('settings.client.api.warning')}</p>
      <div className="settings-inline">
        <CheckField
          checked={value.enabled}
          hint={t('settings.client.api.enabledHint')}
          label={t('settings.client.api.enabled')}
          name="client-api-enabled"
          onChange={(enabled) => onChange({ enabled })}
        />
        <CheckField
          checked={value.network}
          hint={t('settings.client.api.networkHint')}
          label={t('settings.client.api.network')}
          name="client-api-network"
          onChange={(network) => onChange({ network })}
        />
      </div>
      <div className="settings-inline">
        <NumberField
          hint={t('settings.client.api.portHint')}
          label={t('settings.client.api.port')}
          name="client-api-port"
          onChange={(typed) => {
            // A port half typed is not one yet; the field keeps what is typed until it is.
            const port = asPort(typed);
            if (port !== null) onChange({ port });
          }}
          value={value.port}
        />
      </div>
      <ApiPassword isSet={status.passwordSet} told={status.problem !== null} />
      {status.problem !== null && (
        <p className="settings-warn" data-api-problem>
          {status.problem}
        </p>
      )}
      {status.listening && (
        <div className="api-status" data-api-listening>
          <p className="settings-label">{t('settings.client.api.listening')}</p>
          {status.addresses.map((address) => (
            <CopyLine key={address} text={address} />
          ))}
          <p className="settings-label">{t('settings.client.api.try')}</p>
          <CopyLine
            text={`curl -H 'Authorization: Bearer ${t('settings.client.api.passwordWord')}' ${status.addresses[0] ?? ''}/`}
          />
        </div>
      )}
    </fieldset>
  );
}
