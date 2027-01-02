/**
 * What one character's dial over SSH logs in with, and which server keys it
 * trusts. Read at each dial, so a password, a key or a passphrase changed on
 * the settings page is what the next one uses.
 */
import fs from 'node:fs';

import type { ServerKeys } from '../app/ServerKeys';
import { t } from '../app/i18n';
import { SshRefused, unlockedKey, type SshAccess, type SshCredentials } from '../net/ssh';
import { sshNameAndPassword, type SshAccount } from '../../shared/ssh';
import type { LoginAccount } from '../../shared/login';

export interface SshLoginParts {
  /** The character's `ssh:` block and its own account; null once its file is gone. */
  account(): { ssh: SshAccount; account: LoginAccount } | null;
  /** Where its private key is kept (`sshKeyFile`). */
  keyFile: string;
  servers: Pick<ServerKeys, 'check'>;
  notice(message: string): void;
}

export function sshLogin(parts: SshLoginParts): SshAccess {
  /** Unlocking takes this thread about 250 ms, so a redial of the same key does not. */
  let unlocked: {
    text: string;
    passphrase: string;
    key: ReturnType<typeof unlockedKey>;
  } | null = null;

  return {
    async credentials(): Promise<SshCredentials> {
      const own = parts.account();
      if (own === null) throw new SshRefused(t('session.connection.sshNoAccount'));
      const { username, password } = sshNameAndPassword(own.ssh, own.account);
      if (own.ssh.login === 'password') return { username, secret: { kind: 'password', password } };

      const { passphrase } = own.ssh;
      const text = await keyText(parts.keyFile);
      if (unlocked === null || unlocked.text !== text || unlocked.passphrase !== passphrase) {
        unlocked = { text, passphrase, key: unlockedKey(text, passphrase) };
      }
      return { username, secret: { kind: 'key', key: unlocked.key } };
    },

    async trusts(target, fingerprint) {
      const answer = await parts.servers.check(target.host, target.sshPort, fingerprint);
      if (answer === 'new')
        parts.notice(t('session.connection.sshServerNew', { host: target.host, fingerprint }));
      return answer !== 'changed';
    }
  };
}

async function keyText(file: string): Promise<string> {
  try {
    return await fs.promises.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new SshRefused(t('session.connection.sshNoKey'));
  }
}
