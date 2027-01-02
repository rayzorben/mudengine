/**
 * A character's SSH login as the settings screen reads and writes it: the
 * `ssh:` block of its file, and the private key beside it (`sshKeyFile`).
 * A secret is never handed to the screen, only whether one is on file.
 */
import fs from 'node:fs';
import type { Document } from 'yaml';

import { setKeeping, type EditResult } from './YamlFile';
import { sshKeyFile, type Home } from '../app/home';
import { t } from '../app/i18n';
import { writeWholeSync } from '../app/writeWhole';
import type { SshDraft } from '../../shared/drafts';
import type { ProfileEditable } from '../../shared/ipc';
import { asSshAccount } from '../../shared/ssh';
import { errorMessage, isRecord } from '../../shared/values';

export function sshShown(home: Home, id: string, block: unknown): ProfileEditable['ssh'] {
  const { login, username, password, passphrase } = asSshAccount(block);
  return {
    login,
    username,
    hasPassword: password.length > 0,
    hasPassphrase: passphrase.length > 0,
    hasKey: fs.existsSync(sshKeyFile(home, id))
  };
}

/** The block, written with what it states and taken out once it states nothing. */
export function writeSsh(document: Document, draft: SshDraft): void {
  const stated: unknown = document.toJS();
  const was = asSshAccount(isRecord(stated) ? stated['ssh'] : null);
  const username = draft.username;
  const password = draft.password ?? was.password;
  const passphrase = draft.passphrase ?? was.passphrase;
  const block = {
    ...(draft.login === 'password' ? {} : { login: draft.login }),
    ...(username.length > 0 ? { username } : {}),
    ...(password.length > 0 ? { password } : {}),
    ...(passphrase.length > 0 ? { passphrase } : {})
  };
  if (Object.keys(block).length > 0) setKeeping(document, ['ssh'], block);
  else if (document.hasIn(['ssh'])) document.deleteIn(['ssh']);
}

/** The key as the draft has it: null leaves the one on file, blank removes it. */
export function writeSshKey(home: Home, id: string, key: string | null): EditResult {
  if (key === null) return { ok: true };
  const file = sshKeyFile(home, id);
  const text = key.trim();
  try {
    if (text.length === 0) fs.rmSync(file, { force: true });
    // OpenSSH's own reader wants the last line ended.
    else writeWholeSync(file, `${text}\n`, { mode: 0o600 });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: t('errors.settings.sshKeyUnwritten', { message: errorMessage(error) })
    };
  }
}
