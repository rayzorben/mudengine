import { once } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import ssh2, { type AuthContext, type ServerChannel } from 'ssh2';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ServerKeys } from '../../app/ServerKeys';
import { sshLogin } from '../../session/SshLogin';
import { asSshAccount, type SshAccount } from '../../../shared/ssh';
import { SshRefused } from '../ssh';
import { TelnetClient } from '../TelnetClient';

/**
 * A realm behind an SSH server, as AdeptBBS is (2027-01-02): it takes a login,
 * opens a terminal and writes CP437 with no Telnet in it. `bob` may log in
 * with `hunter2` or with the character's key.
 */
const generated = (): { private: string; public: string } =>
  ssh2.utils.generateKeyPairSync('ed25519');
const CHARACTER = generated();

interface Realm {
  port: number;
  /** Each way of logging in that was tried with something to prove it. */
  tried: string[];
  typed: string;
  sizes: string[];
  say(bytes: Buffer): void;
  hangUp(): void;
  close(): Promise<void>;
}

const open: Array<{ close(): Promise<void> | void }> = [];
let dir = '';

async function realm(hostKey = generated().private, port = 0): Promise<Realm> {
  const state = { tried: [] as string[], typed: '', sizes: [] as string[] };
  let terminal: ServerChannel | null = null;
  const own = ssh2.utils.parseKey(CHARACTER.public);
  if (own instanceof Error || Array.isArray(own)) throw new Error('no key');

  const answer = (context: AuthContext): void => {
    if (context.method === 'none') return context.reject(['password', 'publickey']);
    state.tried.push(context.method);
    const right =
      (context.method === 'password' && context.password === 'hunter2') ||
      (context.method === 'publickey' && context.key.data.equals(own.getPublicSSH()));
    return right && context.username === 'bob' ? context.accept() : context.reject();
  };
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    client.on('error', () => undefined);
    client.on('authentication', (context) => {
      if (context.username !== 'hangs-up') return answer(context);
      state.tried.push(context.method);
      client.end();
    });
    client.on('session', (accept) => {
      const session = accept();
      session.on('pty', (ok, _no, { cols, rows }) => {
        state.sizes.push(`${cols}x${rows}`);
        ok?.();
      });
      session.on('window-change', (_ok, _no, { cols, rows }) =>
        state.sizes.push(`${cols}x${rows}`)
      );
      session.on('shell', (ok) => {
        terminal = ok();
        terminal.on('data', (chunk: Buffer) => (state.typed += chunk.toString('latin1')));
      });
    });
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const made = Object.assign(state, {
    port: (server.address() as AddressInfo).port,
    say: (bytes: Buffer) => void terminal?.write(bytes),
    hangUp: () => void terminal?.close(),
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  });
  open.push(made);
  return made;
}

function dialler(ssh: Partial<SshAccount> = {}): TelnetClient {
  const client = new TelnetClient();
  client.useSsh(
    sshLogin({
      account: () => ({
        ssh: { ...asSshAccount(null), ...ssh },
        account: { username: 'bob', password: 'hunter2' }
      }),
      keyFile: path.join(dir, 'ssh_key'),
      servers: new ServerKeys(path.join(dir, 'server-keys.json')),
      notice: () => undefined
    })
  );
  open.push({ close: () => client.abandon() });
  return client;
}

const dial = (client: TelnetClient, { port }: { port: number }): Promise<void> =>
  client.connect({ host: '127.0.0.1', port: 23, encoding: 'cp437', sshPort: port });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-ssh-'));
});

afterEach(async () => {
  // The clients first: a server waits for its last one before it has closed.
  for (const each of open.splice(0).reverse()) await each.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a realm reached by SSH', () => {
  it('logs in with the account, reads every byte as the game’s and sends Enter as one CR', async () => {
    const at = await realm();
    const client = dialler();
    await dial(client, at);

    const painted = once(client, 'data');
    // 0xFF is a character here; on a Telnet connection it is a command.
    at.say(Buffer.from([0xb0, 0xff, 0x41]));
    expect((await painted)[0]).toBe('░ A');

    client.send('look\r\n');
    client.resize({ cols: 132, rows: 50 });
    await expect.poll(() => at.typed).toBe('look\r');
    await expect.poll(() => at.sizes).toEqual(['80x24', '132x50']);
  });

  it('logs in with the private key where the character has one', async () => {
    fs.writeFileSync(path.join(dir, 'ssh_key'), CHARACTER.private);
    const at = await realm();
    await dial(dialler({ login: 'key' }), at);
    expect(new Set(at.tried)).toEqual(new Set(['publickey']));
  });

  it('refuses for good on a wrong password, and where there is no key to log in with', async () => {
    const at = await realm();
    await expect(dial(dialler({ password: 'wrong' }), at)).rejects.toBeInstanceOf(SshRefused);
    await expect(dial(dialler({ login: 'key' }), at)).rejects.toBeInstanceOf(SshRefused);
  });

  it('takes a server that hangs up during the login as refusing it, at once', async () => {
    const at = await realm();
    const client = dialler({ username: 'hangs-up' });
    const closes: boolean[] = [];
    client.on('close', (graceful) => closes.push(graceful));
    await expect(dial(client, at)).rejects.toBeInstanceOf(SshRefused);
    // One report of it: a `close` as well would be a loss, which is dialled back.
    expect(at.tried).toHaveLength(1);
    expect(closes).toEqual([]);
  });

  it('sends no password to a server whose key has changed', async () => {
    const first = await realm();
    const client = dialler();
    await dial(client, first);
    client.abandon();
    await once(client, 'close');
    await first.close();

    const other = await realm(undefined, first.port);
    await expect(dial(dialler(), other)).rejects.toBeInstanceOf(SshRefused);
    expect(other.tried).toEqual([]);
  });

  it('reports the far end closing the terminal as a loss', async () => {
    const at = await realm();
    const client = dialler();
    await dial(client, at);
    const closed = once(client, 'close');
    at.hangUp();
    expect((await closed)[0]).toBe(false);
    expect(client.connected).toBe(false);
  });
});
