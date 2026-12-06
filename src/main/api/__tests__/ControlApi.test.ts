import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import net from 'node:net';

import { API_OFF, DEFAULT_API, type ApiConfig, type ApiStatus } from '../../../shared/apiConfig';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { Invoke } from '../../../shared/ipc';
import { setTuning } from '../../app/tuning';
import type { Handler } from '../../host/Host';
import { startControlApi, type ControlApi } from '../ControlApi';

const PASSWORD = 'correct horse battery';

interface Reply {
  status: number;
  type: string;
  text: string;
}

function request(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const sent = http.request(
      { host: '127.0.0.1', port, path, method: options.method ?? 'GET', headers: options.headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            type: String(response.headers['content-type'] ?? ''),
            text: Buffer.concat(chunks).toString('utf8')
          })
        );
      }
    );
    sent.on('error', reject);
    sent.end(options.body);
  });
}

const bearer = (password: string): Record<string, string> => ({
  Authorization: `Bearer ${password}`
});

/** A port nothing listens on: asked of the system, then given back. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

interface Started {
  api: ControlApi;
  settings: ApiConfig;
  pushed: ApiStatus[];
  said: string[];
  records: string[];
  handlers: Map<string, Handler>;
  /** The next status pushed after now. */
  next(): Promise<ApiStatus>;
  status(): ApiStatus;
}

const running: ControlApi[] = [];

function start(settings: ApiConfig): Started {
  const pushed: ApiStatus[] = [];
  const said: string[] = [];
  const records: string[] = [];
  const handlers = new Map<string, Handler>();
  const waiting: Array<(status: ApiStatus) => void> = [];
  const state = { settings };
  handlers.set(Invoke.listProfiles, () => []);
  const api = startControlApi({
    transport: { handle: (channel, handler) => void handlers.set(channel, handler) },
    settings: () => state.settings,
    // As the client does it: the options file is written, the store reloads, the change is told.
    setPassword: (password) => {
      state.settings = { ...state.settings, password };
      api.settingsChanged();
      return null;
    },
    push: (status) => {
      pushed.push(status);
      for (const resolve of waiting.splice(0)) resolve(status);
    },
    say: (message) => said.push(message),
    client: {
      handlers: { handler: (_kind, channel) => handlers.get(channel) },
      settings: () => DEFAULT_CONFIG,
      settingsOf: () => null,
      ownFile: () => null,
      writeSettings: () => null,
      logDirectory: () => '/nowhere',
      template: () => '/nowhere/default.yaml',
      record: (_session, text) => records.push(text),
      sessionNamed: () => ''
    }
  });
  running.push(api);
  return {
    api,
    get settings() {
      return state.settings;
    },
    set settings(next: ApiConfig) {
      state.settings = next;
    },
    pushed,
    said,
    records,
    handlers,
    next: () => new Promise((resolve) => waiting.push(resolve)),
    status: () => handlers.get(Invoke.getApi)!({ windowId: -1, send: () => undefined }) as ApiStatus
  };
}

beforeAll(() => {
  // A wrong password waits `wrongPasswordDelayMs`; a test is not the place to wait a second.
  setTuning({
    ...DEFAULT_INTERNAL.tuning,
    api: { ...DEFAULT_INTERNAL.tuning.api, wrongPasswordDelayMs: 1 }
  });
});

afterEach(() => {
  for (const api of running.splice(0)) api.dispose();
});

describe('the control API', () => {
  it('listens nowhere while it is off, and says nothing is wrong', async () => {
    const port = await freePort();
    const off = start({ ...DEFAULT_API, port, password: PASSWORD });
    expect(off.status()).toEqual({
      listening: false,
      addresses: [],
      problem: null,
      passwordSet: true
    });
    await expect(request(port, '/')).rejects.toThrow();
  });

  it('says nothing to the windows while it is off with no password, as it starts', () => {
    const untouched = start(DEFAULT_API);
    expect(untouched.status()).toEqual(API_OFF);
    expect(untouched.pushed).toEqual([]);
  });

  it('takes a password through its own call, says one is set, and never says what it is', async () => {
    const port = await freePort();
    const on = start({ ...DEFAULT_API, enabled: true, port });
    expect(on.status().passwordSet).toBe(false);
    const set = on.handlers.get(Invoke.setApiPassword)!;
    const nobody = { windowId: -1, send: () => undefined };
    // Not text: refused, and nothing is set.
    expect(typeof set(nobody, 12)).toBe('string');
    expect(on.status().passwordSet).toBe(false);

    const listening = on.next();
    expect(set(nobody, PASSWORD)).toBeNull();
    const status = await listening;
    expect(status).toMatchObject({ listening: true, passwordSet: true, problem: null });
    expect(JSON.stringify([on.pushed, on.said, on.records])).not.toContain(PASSWORD);
    expect((await request(port, '/', { headers: bearer(PASSWORD) })).status).toBe(200);

    // Cleared, nothing listens, and the page is told why.
    expect(set(nobody, '')).toBeNull();
    expect(on.status()).toMatchObject({ listening: false, passwordSet: false });
    expect(on.status().problem).toContain('no password');
    await expect(request(port, '/', { headers: bearer(PASSWORD) })).rejects.toThrow();
  });

  it('listens nowhere while on with no password, and says why', async () => {
    const port = await freePort();
    const blank = start({ ...DEFAULT_API, enabled: true, port });
    expect(blank.status().listening).toBe(false);
    expect(blank.status().problem).toContain('no password');
    await expect(request(port, '/')).rejects.toThrow();
  });

  it('listens on this machine once on with a password, and says where', async () => {
    const port = await freePort();
    const on = start({ ...DEFAULT_API, enabled: true, port, password: PASSWORD });
    const status = await on.next();
    expect(status).toEqual({
      listening: true,
      addresses: [`http://127.0.0.1:${port}`],
      problem: null,
      passwordSet: true
    });
    expect(on.status()).toEqual(status);
    expect(on.records).toEqual([`listening on http://127.0.0.1:${port}`]);
    const help = await request(port, '/', { headers: bearer(PASSWORD) });
    expect(help.status).toBe(200);
    expect(help.type).toContain('text/plain');
    expect(help.text).toContain(`http://127.0.0.1:${port}/characters`);
  });

  it('answers the password as Bearer or as Basic, and nobody without it', async () => {
    const port = await freePort();
    const on = start({ ...DEFAULT_API, enabled: true, port, password: PASSWORD });
    await on.next();
    const ok = await request(port, '/characters', { headers: bearer(PASSWORD) });
    expect([ok.status, JSON.parse(ok.text)]).toEqual([200, { characters: [] }]);
    const basic = Buffer.from(`anyone:${PASSWORD}`).toString('base64');
    const viaBasic = await request(port, '/characters', {
      headers: { Authorization: `Basic ${basic}` }
    });
    expect(viaBasic.status).toBe(200);

    const none = await request(port, '/characters');
    expect(none.status).toBe(401);
    expect(none.text).not.toContain('characters"');
    const wrong = await request(port, '/characters', { headers: bearer('guess') });
    expect(wrong.status).toBe(401);
    // Said once for the stretch, with where from and never what was sent.
    expect(on.records.filter((text) => text.startsWith('refused'))).toEqual([
      'refused no password from 127.0.0.1'
    ]);
    expect(on.said.join('\n')).not.toContain('guess');
  });

  it('answers nobody, right password or wrong, while too many wrong ones wait', async () => {
    const quick = DEFAULT_INTERNAL.tuning.api;
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      api: { ...quick, wrongPasswordDelayMs: 400, mostWaiting: 2 }
    });
    try {
      const port = await freePort();
      const on = start({ ...DEFAULT_API, enabled: true, port, password: PASSWORD });
      await on.next();
      let waited = false;
      const wrong = Promise.all(
        ['a', 'b'].map((guess) => request(port, '/characters', { headers: bearer(guess) }))
      ).then((replies) => {
        waited = true;
        return replies;
      });
      // Until both wrong ones are waiting, the right password is still answered; then it is not.
      const seen: number[] = [];
      while (!waited && !seen.includes(429)) {
        seen.push((await request(port, '/characters', { headers: bearer(PASSWORD) })).status);
      }
      expect(seen.at(-1)).toBe(429);
      expect((await wrong).map((reply) => reply.status)).toEqual([401, 401]);
      // The wait over, the right password is answered again.
      expect((await request(port, '/characters', { headers: bearer(PASSWORD) })).status).toBe(200);
    } finally {
      setTuning({ ...DEFAULT_INTERNAL.tuning, api: { ...quick, wrongPasswordDelayMs: 1 } });
    }
  });

  it('refuses a request from a web page before the password is looked at', async () => {
    const port = await freePort();
    const on = start({ ...DEFAULT_API, enabled: true, port, password: PASSWORD });
    await on.next();
    const fromPage = await request(port, '/characters', {
      headers: { ...bearer(PASSWORD), Origin: 'http://example.test' }
    });
    expect(fromPage.status).toBe(403);
  });

  it('reads the password at each request, so a changed one holds from the next', async () => {
    const port = await freePort();
    const on = start({ ...DEFAULT_API, enabled: true, port, password: PASSWORD });
    await on.next();
    on.settings = { ...on.settings, password: 'a new one' };
    on.api.settingsChanged();
    expect((await request(port, '/characters', { headers: bearer(PASSWORD) })).status).toBe(401);
    expect((await request(port, '/characters', { headers: bearer('a new one') })).status).toBe(200);
    // The same place: nothing stopped or started.
    expect(on.pushed).toHaveLength(1);
  });

  it('refuses a body that is not JSON, and reads one that is', async () => {
    const port = await freePort();
    const on = start({ ...DEFAULT_API, enabled: true, port, password: PASSWORD });
    await on.next();
    const bad = await request(port, '/call/listProfiles', {
      method: 'POST',
      headers: bearer(PASSWORD),
      body: 'args=1'
    });
    expect(bad.status).toBe(400);
    const good = await request(port, '/call/listProfiles', {
      method: 'POST',
      headers: bearer(PASSWORD),
      body: '{"args": []}'
    });
    expect([good.status, JSON.parse(good.text)]).toEqual([200, { result: [] }]);
  });

  it('moves when the port changes, and stops when turned off', async () => {
    const [first, second] = [await freePort(), await freePort()];
    const on = start({ ...DEFAULT_API, enabled: true, port: first, password: PASSWORD });
    await on.next();

    on.settings = { ...on.settings, port: second };
    const moved = on.next();
    on.api.settingsChanged();
    expect((await moved).addresses).toEqual([`http://127.0.0.1:${second}`]);
    await expect(request(first, '/', { headers: bearer(PASSWORD) })).rejects.toThrow();
    expect((await request(second, '/', { headers: bearer(PASSWORD) })).status).toBe(200);

    on.settings = { ...on.settings, enabled: false };
    on.api.settingsChanged();
    expect(on.status()).toEqual({ ...API_OFF, passwordSet: true });
    await expect(request(second, '/', { headers: bearer(PASSWORD) })).rejects.toThrow();
    expect(on.records.at(-1)).toBe('stopped listening');
  });

  it('says a port another program holds, and does not try it again until the settings change it', async () => {
    const holder = net.createServer();
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
    const { port } = holder.address() as net.AddressInfo;
    try {
      const on = start({ ...DEFAULT_API, enabled: true, port, password: PASSWORD });
      const failed = await on.next();
      expect(failed.listening).toBe(false);
      expect(failed.problem).toContain(String(port));
      // Another save of the same settings says nothing more.
      on.api.settingsChanged();
      expect(on.pushed).toHaveLength(1);

      const free = await freePort();
      on.settings = { ...on.settings, port: free };
      const listening = on.next();
      on.api.settingsChanged();
      expect((await listening).addresses).toEqual([`http://127.0.0.1:${free}`]);
    } finally {
      await new Promise((resolve) => holder.close(resolve));
    }
  });

  it('answers other machines only with Allow Other Machines on', async () => {
    const port = await freePort();
    const on = start({ ...DEFAULT_API, enabled: true, port, password: PASSWORD, network: true });
    const status = await on.next();
    // This machine first, then each address another machine would use.
    expect(status.addresses[0]).toBe(`http://127.0.0.1:${port}`);
    expect((await request(port, '/', { headers: bearer(PASSWORD) })).status).toBe(200);
  });

  it('stops listening when the client closes', async () => {
    const port = await freePort();
    const on = start({ ...DEFAULT_API, enabled: true, port, password: PASSWORD });
    await on.next();
    on.api.dispose();
    await expect(request(port, '/', { headers: bearer(PASSWORD) })).rejects.toThrow();
    // A settings change after that opens nothing.
    on.api.settingsChanged();
    await expect(request(port, '/', { headers: bearer(PASSWORD) })).rejects.toThrow();
  });
});
