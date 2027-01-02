import { useRef, useState } from 'react';

import FormField, { PasswordField, SelectField, TextField } from './FormField';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { isSshKeySized, type SshDraft } from '@shared/drafts';
import type { ProfileEditable } from '@shared/ipc';
import type { SshLoginKind } from '@shared/ssh';
import { errorMessage } from '@shared/values';

export interface SshFieldsProps {
  value: SshDraft;
  onChange(value: SshDraft): void;
  /** Which secrets are on file; absent while creating. */
  shown: ProfileEditable['ssh'] | undefined;
}

/** What a character logs in to its realm's SSH server with, drawn where the realm is reached by SSH. */
export default function SshFields({ value, onChange, shown }: SshFieldsProps): React.JSX.Element {
  const patch = (change: Partial<SshDraft>): void => onChange({ ...value, ...change });
  // A key file is read while the form may be typed in, so the key joins the form as it is by then.
  const latest = useRef(patch);
  latest.current = patch;
  return (
    <div className="settings-inline">
      <SelectField
        hint={t('settings.ssh.loginHint')}
        label={t('settings.ssh.loginLabel')}
        name="ssh-login"
        onChange={(login) => patch({ login: login as SshLoginKind })}
        options={[
          { value: 'password', label: t('settings.ssh.loginPassword') },
          { value: 'key', label: t('settings.ssh.loginKey') }
        ]}
        value={value.login}
      />
      <TextField
        autoComplete="off"
        label={t('settings.ssh.usernameLabel')}
        name="ssh-username"
        onChange={(username) => patch({ username })}
        placeholder={t('settings.ssh.sameAsAccount')}
        spellCheck={false}
        value={value.username}
      />
      {value.login === 'password' ? (
        <PasswordField
          label={t('settings.ssh.passwordLabel')}
          name="ssh-password"
          onChange={(password) => patch({ password })}
          placeholder={
            value.password === null && shown?.hasPassword
              ? t('settings.profile.passwordPlaceholderSet')
              : t('settings.ssh.sameAsAccount')
          }
          value={value.password ?? ''}
        />
      ) : (
        <>
          <KeyField
            onFile={value.key === null ? shown?.hasKey === true : value.key.length > 0}
            onKey={(key) => latest.current({ key })}
          />
          <PasswordField
            hint={t('settings.ssh.passphraseHint')}
            label={t('settings.ssh.passphraseLabel')}
            name="ssh-passphrase"
            onChange={(passphrase) => patch({ passphrase })}
            placeholder={
              value.passphrase === null && shown?.hasPassphrase
                ? t('settings.profile.passwordPlaceholderSet')
                : t('settings.profile.passwordPlaceholderUnset')
            }
            value={value.passphrase ?? ''}
          />
        </>
      )}
    </div>
  );
}

/** The private key, read from a file on the viewer's own machine, so a browser can hand one over too. */
function KeyField({
  onFile,
  onKey
}: {
  onFile: boolean;
  onKey(text: string): void;
}): React.JSX.Element {
  const picker = useRef<HTMLInputElement>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const read = async (file: File): Promise<void> => {
    try {
      const text = await file.text();
      if (!isSshKeySized(text))
        return setRefused(t('settings.ssh.keyNotAKey', { file: file.name }));
      setRefused(null);
      onKey(text);
    } catch (error) {
      setRefused(errorMessage(error));
    }
  };
  return (
    <FormField
      hint={t('settings.ssh.keyHint')}
      label={t('settings.ssh.keyLabel')}
      name="ssh-key"
      wide="pair"
    >
      {({ describedBy }) => (
        <div className="settings-control-row">
          <input
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              // The same file chosen again is a change too.
              event.target.value = '';
              if (file !== undefined) void read(file);
            }}
            ref={picker}
            type="file"
          />
          <button
            aria-describedby={describedBy}
            className="quiet"
            onClick={() => picker.current?.click()}
            onMouseDown={keepFocus}
            type="button"
          >
            {onFile ? t('settings.ssh.keyReplace') : t('settings.ssh.keyChoose')}
          </button>
          {onFile && (
            <button
              className="quiet"
              onClick={() => onKey('')}
              onMouseDown={keepFocus}
              type="button"
            >
              {t('settings.ssh.keyRemove')}
            </button>
          )}
          {refused !== null && <span className="settings-warn">{refused}</span>}
        </div>
      )}
    </FormField>
  );
}
