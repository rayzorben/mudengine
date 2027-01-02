/**
 * Realms reached by SSH: what each character logs in with (`SshLogin`), and
 * the realm page's way back from a server whose key has changed, both over
 * the one book of the servers' keys.
 */
import { sshKeyFile, type Home } from '../app/home';
import { ServerKeys } from '../app/ServerKeys';
import type { Transport } from '../host/Host';
import type { SshAccess } from '../net/ssh';
import { sshLogin } from '../session/SshLogin';
import { Invoke } from '../../shared/ipc';
import type { Profile } from '../../shared/profiles';

export interface SshDeps {
  home: Home;
  transport: Pick<Transport, 'handle'>;
  profileFor(id: string): Profile | undefined;
  notice(message: string, session: string): void;
}

/** Answers the realm page, and hands back each session's way in. */
export function handleSsh(deps: SshDeps): (id: string) => SshAccess {
  const { home, transport, profileFor, notice } = deps;
  const servers = new ServerKeys(home.state('server-keys.json'));

  transport.handle(Invoke.forgetServerKey, (_caller, host: unknown, port: unknown) =>
    typeof host === 'string' && typeof port === 'number' ? servers.forget(host, port) : false
  );

  return (id) =>
    sshLogin({
      account: () => {
        const profile = profileFor(id);
        return profile === undefined
          ? null
          : { ssh: profile.ssh, account: profile.config.connection.login };
      },
      keyFile: sshKeyFile(home, id),
      servers,
      notice: (message) => notice(message, id)
    });
}
