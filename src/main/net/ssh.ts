/**
 * An SSH connection as `TelnetClient` takes one: dialled, logged in and given
 * a terminal before it says `connect`. The game's bytes carry no Telnet on it,
 * so `0xFF` is a character, and Enter is a bare CR, as a terminal's is.
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import ssh2, { type ClientChannel, type ParsedKey, type PublicKeyAuthMethod } from 'ssh2';

import type { Framing, Wire, WireSocket } from './wire';
import { t } from '../app/i18n';
import type { ConnectionTarget, TerminalSize } from '../../shared/types';
import { errorMessage } from '../../shared/values';

/** Where a target is dialled over SSH. */
export type SshTarget = Pick<ConnectionTarget, 'host'> & { readonly sshPort: number };

export interface SshCredentials {
  username: string;
  /** What is logged in with: the password, or the private key unlocked (`unlockedKey`). */
  secret: { kind: 'password'; password: string } | { kind: 'key'; key: ParsedKey };
}

/** What a dial over SSH asks the session for. */
export interface SshAccess {
  /** What to log in with. Throws `SshRefused` where there is no usable key. */
  credentials(): Promise<SshCredentials>;
  /** Whether the server's key is the one kept for it. A server never met is trusted and its key kept. */
  trusts(target: SshTarget, fingerprint: string): Promise<boolean>;
}

/** The SSH login cannot work until the player changes something, so it is not dialled again. */
export class SshRefused extends Error {}

/** A private key's text as a key to log in with. Takes about 250 ms of this thread where it has a passphrase. */
export function unlockedKey(text: string, passphrase: string): ParsedKey {
  const parsed = ssh2.utils.parseKey(text, passphrase.length > 0 ? passphrase : undefined);
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (key === undefined || key instanceof Error) {
    throw new SshRefused(t('session.connection.sshKeyUnread', { detail: errorMessage(key) }));
  }
  if (!key.isPrivateKey()) throw new SshRefused(t('session.connection.sshKeyPublic'));
  return key;
}

/** `SHA256:…`, as `ssh` itself prints a server's key. */
function fingerprintOf(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

export function sshWire(target: SshTarget, access: SshAccess, size: TerminalSize): Wire {
  const socket = new SshSocket(target, access, size);
  return {
    socket,
    framing: BARE,
    resize: (to) => (socket.resize(to) ? `SSH window-change ${to.cols}x${to.rows}` : null)
  };
}

/** No framing: every byte is the game's. */
const BARE: Framing = {
  localEnabled: [],
  remoteEnabled: [],
  binary: true,
  suppressGoAhead: true,
  remoteEcho: true,
  receive: (chunk) => ({ data: chunk, reply: Buffer.alloc(0), events: [], promptMarks: [] }),
  encode: (text) => Buffer.from(text.replace(/\r\n/g, '\r'), 'latin1')
};

/** What ended a login, as the refusal it is. */
function refusalOf(error: Error & { level?: string }): SshRefused {
  if (error instanceof SshRefused) return error;
  return new SshRefused(
    error.level === 'client-authentication'
      ? t('session.connection.sshLoginRefused')
      : t('session.connection.sshLoginDropped')
  );
}

const byKey = (username: string, key: ParsedKey): PublicKeyAuthMethod => ({
  type: 'publickey',
  username,
  key
});

class SshSocket extends EventEmitter implements WireSocket {
  destroyed = false;
  private readonly client = new ssh2.Client();
  private tcp: net.Socket | null = null;
  private channel: ClientChannel | null = null;
  private closed = false;
  /**
   * How far the dial has got. A server that refuses a login may say so, send a
   * disconnect or just hang up, so any end it makes between the password going
   * out and the login being taken is a refusal: dialled again, the same
   * password would go out at every try. One that says nothing at all is an
   * unanswered dial, as a BBS that is restarting is, and is dialled again.
   */
  private stage: 'dialling' | 'login' | 'taken' | 'open' = 'dialling';

  constructor(
    private readonly target: SshTarget,
    private readonly access: SshAccess,
    private size: TerminalSize
  ) {
    super();
    void this.open().catch((error: unknown) => {
      this.fail(error instanceof Error ? error : new Error(errorMessage(error)));
      this.destroy();
    });
  }

  write(bytes: Buffer): void {
    this.channel?.write(bytes);
  }

  end(): void {
    this.channel?.end();
    this.client.end();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.client.destroy();
    this.tcp?.destroy();
    // Given up while the key was still being read: no socket will say it closed.
    if (this.tcp === null) queueMicrotask(() => this.gone());
  }

  /** False until the terminal is open, which opens at the size last asked for. */
  resize(size: TerminalSize): boolean {
    this.size = size;
    if (this.channel === null) return false;
    this.channel.setWindow(size.rows, size.cols, 0, 0);
    return true;
  }

  private async open(): Promise<void> {
    const { username, secret } = await this.access.credentials();
    if (this.destroyed) return;

    const tcp = net.createConnection({ host: this.target.host, port: this.target.sshPort });
    this.tcp = tcp;
    tcp.setNoDelay(true);
    tcp.once('lookup', (error: Error | null, address: string) =>
      this.emit('lookup', error, address)
    );
    tcp.once('close', () => this.gone());

    const { client } = this;
    client.on('error', (error) => this.fail(error));
    client.on('handshake', ({ kex, serverHostKey, cs }) =>
      this.emit('note', `SSH ${kex}, ${serverHostKey}, ${cs.cipher}`)
    );
    client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) =>
      finish(prompts.map(() => (secret.kind === 'password' ? secret.password : '')))
    );
    client.on('ready', () => {
      this.stage = 'taken';
      this.openTerminal();
    });
    client.connect({
      sock: tcp,
      username,
      ...(secret.kind === 'password'
        ? { password: secret.password, tryKeyboard: true }
        : // `privateKey` takes only text, which would be unlocked again at every dial.
          { authHandler: [byKey(username, secret.key)] }),
      // The dial has its own deadline (`TelnetClient.connect`).
      readyTimeout: 0,
      hostVerifier: (key: Buffer, verify: (trusted: boolean) => void): void => {
        this.access.trusts(this.target, fingerprintOf(key)).then(
          (trusted) => {
            if (!trusted) this.fail(new SshRefused(t('session.connection.sshServerChanged')));
            // Asked again when the two ends change keys later, with the login long taken.
            else if (this.stage === 'dialling') this.stage = 'login';
            verify(trusted);
          },
          (error: unknown) => {
            this.fail(new SshRefused(errorMessage(error)));
            verify(false);
          }
        );
      }
    });
  }

  private openTerminal(): void {
    const { cols, rows } = this.size;
    this.client.shell({ term: 'ansi', cols, rows }, (error, channel) => {
      if (error) {
        this.fail(error);
        this.destroy();
        return;
      }
      this.channel = channel;
      channel.on('error', (failed: Error) => this.fail(failed));
      channel.on('close', () => this.client.end());
      this.stage = 'open';
      this.emit('connect');
      channel.on('data', (chunk: Buffer) => this.emit('data', chunk));
      channel.stderr.on('data', (chunk: Buffer) => this.emit('data', chunk));
    });
  }

  /** Dropped where nobody listens: a dial reports its first fault, and `close` reports the rest. */
  private fail(error: Error & { level?: string }): void {
    if (this.listenerCount('error') === 0) return;
    this.emit('error', this.stage === 'login' ? refusalOf(error) : error);
  }

  private gone(): void {
    if (this.closed) return;
    this.closed = true;
    // The far end hung up on the dial without a word, and a dial ends in `connect` or `error`.
    if (!this.destroyed && this.stage !== 'open')
      this.fail(new Error(t('session.connection.sshClosedEarly')));
    this.destroyed = true;
    this.emit('close');
  }
}
