/**
 * Connecting to a realm over SSH: the port a realm states, and what a
 * character logs in to the SSH server with. The account the game itself asks
 * for is `login.ts`'s. The private key is never here: it is a file of its own
 * in the character's folder (`sshKeyFile`), read only by the dial.
 */
import { int, isRecord, oneOf, str } from './values';

export const DEFAULT_SSH_PORT = 22;

/** A realm's `ssh:` block: where its SSH server is. */
export interface SshServer {
  port: number;
}

/** The block, or null where the realm is reached by Telnet. What it gives reads back as itself. */
export function asSshServer(block: unknown): SshServer | null {
  return isRecord(block) ? { port: int(block['port'], DEFAULT_SSH_PORT, 1, 65535) } : null;
}

export const SSH_LOGINS = ['password', 'key'] as const;
export type SshLoginKind = (typeof SSH_LOGINS)[number];

/** A character's `ssh:` block. Blank is the character's own account. */
export interface SshAccount {
  login: SshLoginKind;
  username: string;
  password: string;
  /** What unlocks the private key, blank for a key with none. */
  passphrase: string;
}

export function asSshAccount(block: unknown): SshAccount {
  const raw = isRecord(block) ? block : {};
  const typed = (key: string): string => (typeof raw[key] === 'string' ? raw[key] : '');
  return {
    login: oneOf(raw['login'], SSH_LOGINS, 'password'),
    username: str(raw['username'], ''),
    password: typed('password'),
    passphrase: typed('passphrase')
  };
}

/**
 * The username sent where the character has none: SSH cannot log in without
 * one, and a BBS that takes any name (AdeptBBS, 2027-01-02) then asks for the
 * User-ID on its own login screen.
 */
export const SSH_NO_NAME = 'mudengine';

/** The name and password sent, the character's own account standing in for a blank. */
export function sshNameAndPassword(
  ssh: SshAccount,
  account: { username: string; password: string }
): { username: string; password: string } {
  const username = ssh.username || account.username || SSH_NO_NAME;
  return { username, password: ssh.password || account.password };
}
