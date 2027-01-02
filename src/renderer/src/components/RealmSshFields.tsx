import { useState } from 'react';

import FormField, { NumberField, SelectField } from './FormField';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { port as asPort } from '@shared/drafts';
import { DEFAULT_SSH_PORT, type SshServer } from '@shared/ssh';
import { errorMessage } from '@shared/values';

export interface RealmSshFieldsProps {
  host: string;
  /** Null where the realm is reached by Telnet. */
  ssh: SshServer | null;
  onChange(ssh: SshServer | null): void;
}

/** Whether a realm is reached by Telnet or SSH, and for SSH its port and the server key kept for it. */
export default function RealmSshFields({
  host,
  ssh,
  onChange
}: RealmSshFieldsProps): React.JSX.Element {
  return (
    <div className="settings-inline">
      <SelectField
        hint={t('settings.ssh.connectHint')}
        label={t('settings.ssh.connectLabel')}
        name="server-protocol"
        onChange={(value) => onChange(value === 'ssh' ? (ssh ?? { port: DEFAULT_SSH_PORT }) : null)}
        options={[
          { value: 'telnet', label: t('settings.ssh.telnet') },
          { value: 'ssh', label: t('settings.ssh.ssh') }
        ]}
        value={ssh === null ? 'telnet' : 'ssh'}
      />
      {ssh !== null && (
        <>
          <NumberField
            hint={t('settings.ssh.portHint')}
            label={t('settings.ssh.portLabel')}
            name="server-ssh-port"
            onChange={(typed) => {
              // A port half typed is not one yet; the field keeps what is typed until it is.
              const port = asPort(typed);
              if (port !== null) onChange({ port });
            }}
            value={ssh.port}
          />
          <ForgetKey host={host} key={`${host}:${ssh.port}`} port={ssh.port} />
        </>
      )}
    </div>
  );
}

function ForgetKey({ host, port }: { host: string; port: number }): React.JSX.Element {
  const [answer, setAnswer] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const forget = (): void => {
    setFailed(null);
    window.mudengine.forgetServerKey(host, port).then(
      (had) => setAnswer(had ? t('settings.ssh.forgotten') : t('settings.ssh.noKey')),
      (error: unknown) => setFailed(errorMessage(error))
    );
  };
  return (
    <>
      <FormField
        hint={t('settings.ssh.forgetHint')}
        label={t('settings.ssh.forgetLabel')}
        name="server-key"
      >
        {({ describedBy }) => (
          <button
            aria-describedby={describedBy}
            className="quiet"
            onClick={forget}
            onMouseDown={keepFocus}
            type="button"
          >
            {answer ?? t('settings.ssh.forget')}
          </button>
        )}
      </FormField>
      {failed !== null && <p className="settings-warn">{failed}</p>}
    </>
  );
}
