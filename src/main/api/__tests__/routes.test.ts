import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DEFAULT_CONFIG, type AppConfig } from '../../../shared/config';
import type { LayerWrite } from '../../../shared/extensions';
import { Invoke, Send } from '../../../shared/ipc';
import type { Handler } from '../../host/Host';
import {
  ApiRoutes,
  channelNamed,
  withoutPasswords,
  type ApiAnswer,
  type ApiClient,
  type ApiRequest
} from '../routes';

let dir = '';
let template = '';

/** A client of two characters, one loaded, answering as the real handlers do. */
function fakeClient(): {
  client: ApiClient;
  calls: Array<{ channel: string; args: unknown[] }>;
  records: Array<{ session: string; text: string }>;
  writes: Array<{ id: string; writes: readonly LayerWrite[] }>;
  refuseWrites(error: string | null): void;
} {
  const calls: Array<{ channel: string; args: unknown[] }> = [];
  const records: Array<{ session: string; text: string }> = [];
  const writes: Array<{ id: string; writes: readonly LayerWrite[] }> = [];
  let refusal: string | null = null;
  let thorn: AppConfig = structuredClone(DEFAULT_CONFIG);
  thorn.connection.login.password = 'hunter2secret';
  const summaries = [
    { id: 'thorn', name: 'Thorn the Unready', loaded: true, serverName: 'Paradigm', target: {} },
    { id: 'yang', name: 'Yang', loaded: false, serverName: 'MajorBBS', target: {} }
  ];
  const invoke: Record<string, Handler> = {
    [Invoke.listProfiles]: () => summaries,
    [Invoke.getState]: (_caller, id: string) => ({ phase: 'connected', of: id }),
    [Invoke.getCharacter]: () => ({ vitals: { hp: 40, hpMax: null } }),
    [Invoke.getAutomation]: () => ({ enabled: true }),
    [Invoke.getWalk]: () => ({ status: 'idle' }),
    [Invoke.getLines]: () => [1, 2, 3, 4, 5].map((seq) => ({ seq, plain: `line ${seq}` })),
    [Invoke.getDebug]: () => ({
      records: [1, 2, 3].map((seq) => ({ seq, at: seq, kind: 'event', tag: 'out', text: 'par' })),
      dropped: 7
    }),
    [Invoke.ask]: (_caller, _id: string, line: string) => line !== 'refuse me',
    [Invoke.startLoop]: () => {
      throw new Error('the loop is gone');
    },
    [Invoke.disconnect]: () => undefined
  };
  const send: Record<string, Handler> = { [Send.clientReady]: () => undefined };
  const wrapped = (table: Record<string, Handler>, channel: string): Handler | undefined => {
    const handler = table[channel];
    if (handler === undefined) return undefined;
    return (caller, ...args: unknown[]) => {
      calls.push({ channel, args });
      return handler(caller, ...args);
    };
  };
  return {
    calls,
    records,
    writes,
    refuseWrites: (error) => (refusal = error),
    client: {
      handlers: {
        handler: (kind, channel) => wrapped(kind === 'invoke' ? invoke : send, channel)
      },
      settings: () => DEFAULT_CONFIG,
      settingsOf: (id) => (id === 'thorn' ? thorn : id === 'yang' ? DEFAULT_CONFIG : null),
      ownFile: (id) =>
        id === 'thorn'
          ? 'name: Thorn\naccount:\n  username: thorn\n  password: hunter2secret\n'
          : null,
      writeSettings: (id, asked) => {
        writes.push({ id, writes: asked });
        if (refusal !== null) return refusal;
        // Live at once, as the store applies an edit before it is written.
        thorn = structuredClone(thorn);
        for (const [at, value] of asked) {
          const holder = at
            .slice(0, -1)
            .reduce<Record<string, unknown>>(
              (node, key) => node[key] as Record<string, unknown>,
              thorn.automation as unknown as Record<string, unknown>
            );
          holder[at[at.length - 1]!] = value;
        }
        return null;
      },
      logDirectory: () => path.join(dir, 'logs'),
      template: () => template,
      record: (session, text) => records.push({ session, text }),
      sessionNamed: (candidate) => (candidate === 'thorn' ? 'thorn' : '')
    }
  };
}

let fake = fakeClient();
let routes = new ApiRoutes(fake.client);

function ask(method: string, at: string, body: unknown = null): Promise<ApiAnswer> {
  const url = new URL(at, 'http://localhost');
  const request: ApiRequest = {
    method,
    path: url.pathname.split('/').filter(Boolean).map(decodeURIComponent),
    query: url.searchParams,
    body,
    base: 'http://127.0.0.1:8787'
  };
  return routes.answer(request);
}

/** A JSON answer's status and value; fails on any other kind. */
async function json(method: string, at: string, body: unknown = null): Promise<[number, any]> {
  const answer = await ask(method, at, body);
  if (answer.kind !== 'json') throw new Error(`${method} ${at} answered ${answer.kind}`);
  return [answer.status, answer.value];
}

async function streamed(answer: ApiAnswer): Promise<string> {
  if (answer.kind !== 'stream') throw new Error(`answered ${answer.kind}`);
  const chunks: Buffer[] = [];
  for await (const chunk of answer.stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-api-routes-'));
  fs.mkdirSync(path.join(dir, 'logs'));
  fs.writeFileSync(
    path.join(dir, 'logs', '2026-12-06_10-00-00_thorn.activity.log'),
    'a out par\nb refused heal: no mana\nc out heal\n'
  );
  template = path.join(dir, 'default.yaml');
  fs.writeFileSync(template, '# Resting.\nautomation:\n  health:\n    restBelow: 0.35\n');
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
  fake = fakeClient();
  routes = new ApiRoutes(fake.client);
});

describe('a password in what the API reads', () => {
  it('says only whether one is set, however deep', () => {
    expect(
      withoutPasswords({
        api: { password: 'abc', port: 1 },
        login: { password: '' },
        rows: [{ password: 'x', name: 'n' }],
        // A key that is not a text is left alone: it is no password.
        other: { password: 3 }
      })
    ).toEqual({
      api: { password: '(set)', port: 1 },
      login: { password: '' },
      rows: [{ password: '(set)', name: 'n' }],
      other: { password: 3 }
    });
  });
});

describe('a method named to /call', () => {
  it('is found by its name or by its channel, as invoke or send', () => {
    expect(channelNamed('startLoop')).toEqual({ kind: 'invoke', channel: Invoke.startLoop });
    expect(channelNamed(Invoke.startLoop)).toEqual({ kind: 'invoke', channel: Invoke.startLoop });
    expect(channelNamed('clientReady')).toEqual({ kind: 'send', channel: Send.clientReady });
    expect(channelNamed('constructor')).toBeNull();
    expect(channelNamed('no-such')).toBeNull();
  });
});

describe('GET /', () => {
  it('explains the API in text, with the address it was reached at', async () => {
    const answer = await ask('GET', '/');
    expect(answer.kind).toBe('text');
    if (answer.kind !== 'text') return;
    expect(answer.text).toContain('http://127.0.0.1:8787/characters');
    // Every route family the router answers is on the page.
    for (const route of ['/characters', '/settings', '/logs', '/channels', '/call/'])
      expect(answer.text).toContain(route);
  });

  it('refuses a path there is none of, and says where the list is', async () => {
    expect(await json('GET', '/nope')).toEqual([
      404,
      { error: 'There is no /nope. GET / lists what there is.' }
    ]);
  });
});

describe('/characters', () => {
  it('lists every character, with the connection of a loaded one', async () => {
    const [status, value] = await json('GET', '/characters');
    expect(status).toBe(200);
    expect(value.characters).toEqual([
      {
        id: 'thorn',
        name: 'Thorn the Unready',
        realm: 'Paradigm',
        target: {},
        loaded: true,
        connection: { phase: 'connected', of: 'thorn' }
      },
      { id: 'yang', name: 'Yang', realm: 'MajorBBS', target: {}, loaded: false, connection: null }
    ]);
  });

  it('answers one character by id or by name in any case', async () => {
    const [, byId] = await json('GET', '/characters/THORN');
    const [, byName] = await json('GET', '/characters/thorn%20the%20unready');
    expect(byName).toEqual(byId);
    expect(byId).toMatchObject({
      id: 'thorn',
      loaded: true,
      connection: { phase: 'connected' },
      // Unknown stays unknown: a null maximum is not a zero.
      character: { vitals: { hp: 40, hpMax: null } },
      automation: { enabled: true },
      walk: { status: 'idle' }
    });
  });

  it('answers a character that is not loaded with what only a session has as null', async () => {
    const [status, value] = await json('GET', '/characters/yang');
    expect(status).toBe(200);
    expect(value).toMatchObject({ id: 'yang', loaded: false, connection: null, character: null });
    // Nothing was asked of a session that is not there.
    expect(fake.calls.map((call) => call.channel)).toEqual([Invoke.listProfiles]);
  });

  it('names the characters there are when it knows none by that name', async () => {
    expect(await json('GET', '/characters/soul')).toEqual([
      404,
      { error: 'No character is called "soul".', characters: ['thorn', 'yang'] }
    ]);
  });

  it('reads the settings with every password hidden', async () => {
    const [status, value] = await json('GET', '/characters/thorn/settings');
    expect(status).toBe(200);
    expect(value.resolved.connection.login.password).toBe('(set)');
    expect(value.own).toEqual({ name: 'Thorn', account: { username: 'thorn', password: '(set)' } });
    expect(JSON.stringify(value)).not.toContain('hunter2secret');
  });

  it('answers the last lines of the screen, and the trace past a sequence number', async () => {
    const [, screen] = await json('GET', '/characters/thorn/screen?last=2');
    expect(screen.lines.map((line: { seq: number }) => line.seq)).toEqual([4, 5]);
    const [, trace] = await json('GET', '/characters/thorn/debug?since=1');
    expect(trace.records.map((record: { seq: number }) => record.seq)).toEqual([2, 3]);
    expect(trace.dropped).toBe(7);
    const [, all] = await json('GET', '/characters/thorn/debug');
    expect(all.records).toHaveLength(3);
  });

  it('refuses the screen of a character that is not loaded, and says how to load it', async () => {
    const [status, value] = await json('GET', '/characters/yang/screen');
    expect(status).toBe(409);
    expect(value.error).toContain('/call/loadProfile');
  });
});

describe('PATCH /characters/ID/settings', () => {
  it('writes settings under automation, records it first, and answers before and after', async () => {
    const before = DEFAULT_CONFIG.automation.health.restBelow;
    const [status, value] = await json('PATCH', '/characters/thorn/settings', {
      'automation.health.restBelow': 0.6
    });
    expect(status).toBe(200);
    expect(value).toEqual({
      changed: [{ path: 'automation.health.restBelow', before, after: 0.6 }]
    });
    expect(fake.writes).toEqual([{ id: 'thorn', writes: [[['health', 'restBelow'], 0.6]] }]);
    expect(fake.records).toEqual([
      { session: 'thorn', text: 'PATCH settings health.restBelow=0.6' }
    ]);
  });

  it('refuses a value of another kind than the setting holds, and writes nothing', async () => {
    const [status, value] = await json('PATCH', '/characters/thorn/settings', {
      'automation.health.restBelow': '60%'
    });
    expect(status).toBe(400);
    expect(value.error).toContain('not the kind of value');
    expect(fake.writes).toEqual([]);
    // What was asked for and not done is in the character's record, with why.
    expect(fake.records).toEqual([
      {
        session: 'thorn',
        text: 'refused PATCH settings: automation.health.restBelow is not the kind of value the setting holds.'
      }
    ]);
  });

  it('refuses the whole request for one path outside automation', async () => {
    const [status, value] = await json('PATCH', '/characters/thorn/settings', {
      'automation.health.restBelow': 0.6,
      'ui.theme': 'dark'
    });
    expect(status).toBe(400);
    expect(value.error).toContain('ui.theme');
    expect(fake.writes).toEqual([]);
    expect(fake.records.map((record) => record.text)).toEqual([
      expect.stringContaining('refused PATCH settings: ui.theme is not under "automation"')
    ]);
  });

  it("answers the editor's refusal, as for a setting the client does not have", async () => {
    fake.refuseWrites('These are not settings this client has: health.nope.');
    const [status, value] = await json('PATCH', '/characters/thorn/settings', {
      'automation.health.nope': 1
    });
    expect([status, value]).toEqual([
      400,
      { error: 'These are not settings this client has: health.nope.' }
    ]);
  });

  it('refuses a body that is not an object of settings', async () => {
    expect((await json('PATCH', '/characters/thorn/settings', []))[0]).toBe(400);
    expect((await json('PATCH', '/characters/thorn/settings', {}))[0]).toBe(400);
    expect((await json('PATCH', '/characters/thorn/settings', null))[0]).toBe(400);
  });
});

describe('POST /characters/ID/command', () => {
  it('hands one line to the command queue and records its length, never its text', async () => {
    expect(await json('POST', '/characters/thorn/command', { line: 'par' })).toEqual([
      200,
      { sent: true }
    ]);
    expect(fake.calls.at(-1)).toEqual({ channel: Invoke.ask, args: ['thorn', 'par'] });
    expect(fake.records).toEqual([{ session: 'thorn', text: 'POST command (3 chars)' }]);
  });

  it('says a line the client did not take', async () => {
    const [status, value] = await json('POST', '/characters/thorn/command', { line: 'refuse me' });
    expect(status).toBe(409);
    expect(value.error).toContain('did not take it');
    expect(fake.records.map((record) => record.text)).toEqual([
      'POST command (9 chars)',
      'refused POST command: thorn did not take it: not connected, or not one printable line.'
    ]);
  });

  it('refuses a body with no line, and a character that is not loaded', async () => {
    expect((await json('POST', '/characters/thorn/command', { text: 'par' }))[0]).toBe(400);
    expect((await json('POST', '/characters/yang/command', { line: 'par' }))[0]).toBe(409);
    expect(fake.calls.some((call) => call.channel === Invoke.ask)).toBe(false);
  });
});

describe('/settings', () => {
  it('reads the settings every character inherits, passwords hidden', async () => {
    const [status, value] = await json('GET', '/settings');
    expect(status).toBe(200);
    expect(value.api).toEqual({ ...DEFAULT_CONFIG.api, password: '' });
    expect(value.automation.health.restBelow).toBe(DEFAULT_CONFIG.automation.health.restBelow);
  });

  it('describes settings from the template, and answers the template whole', async () => {
    const [, guide] = await json('GET', '/settings/guide?under=automation.health');
    expect(guide.settings.map((entry: { path: string }) => entry.path)).toEqual([
      'automation.health',
      'automation.health.restBelow'
    ]);
    const whole = await ask('GET', '/settings/template');
    expect(whole).toMatchObject({ kind: 'text', text: fs.readFileSync(template, 'utf8') });
  });
});

describe('/logs', () => {
  it('lists the log folder and narrows it', async () => {
    const [, all] = await json('GET', '/logs');
    expect(all.directory).toBe(path.join(dir, 'logs'));
    expect(all.files.map((file: { name: string }) => file.name)).toEqual([
      '2026-12-06_10-00-00_thorn.activity.log'
    ]);
    const [, none] = await json('GET', '/logs?character=yang');
    expect(none.files).toEqual([]);
    expect((await json('GET', '/logs?kind=nonsense'))[0]).toBe(400);
  });

  it('answers a file whole with its size, or its chosen lines without one', async () => {
    const whole = await ask('GET', '/logs/2026-12-06_10-00-00_thorn.activity.log');
    expect(whole).toMatchObject({ kind: 'stream', bytes: 45 });
    expect(await streamed(whole)).toBe('a out par\nb refused heal: no mana\nc out heal\n');
    const some = await ask(
      'GET',
      '/logs/2026-12-06_10-00-00_thorn.activity.log?contains=HEAL&tail=1'
    );
    expect(some).toMatchObject({ kind: 'stream', bytes: null });
    expect(await streamed(some)).toBe('c out heal\n');
  });

  it('refuses a file outside the log folder, and a tail that is no number', async () => {
    // The template is there, beside the folder, and is not a log.
    expect(fs.existsSync(template)).toBe(true);
    expect((await json('GET', '/logs/..%2Fdefault.yaml'))[0]).toBe(404);
    expect((await json('GET', '/logs/2026-12-06_10-00-00_thorn.activity.log?tail=many'))[0]).toBe(
      400
    );
  });
});

describe('/channels and /call', () => {
  it('lists every method with its channel', async () => {
    const [, value] = await json('GET', '/channels');
    expect(value.invoke.startLoop).toBe(Invoke.startLoop);
    expect(value.send.clientReady).toBe(Send.clientReady);
  });

  it('answers the description of every method as text', async () => {
    const answer = await ask('GET', '/channels/source');
    expect(answer.kind).toBe('text');
    if (answer.kind === 'text') expect(answer.text).toContain('export interface IpcApi');
  });

  it('runs the handler a window would reach, with the arguments given, and records it', async () => {
    expect(await json('POST', '/call/getState', { args: ['thorn'] })).toEqual([
      200,
      { result: { phase: 'connected', of: 'thorn' } }
    ]);
    expect(fake.calls.at(-1)).toEqual({ channel: Invoke.getState, args: ['thorn'] });
    // Under the character the first argument names; a bare list of arguments reads the same.
    expect(fake.records).toEqual([{ session: 'thorn', text: 'POST /call/getState' }]);
    expect((await json('POST', `/call/${Invoke.getState}`, ['thorn']))[1]).toEqual({
      result: { phase: 'connected', of: 'thorn' }
    });
  });

  it('answers null for a call that answers nothing, and reaches a send channel', async () => {
    expect(await json('POST', '/call/disconnect', { args: ['thorn'] })).toEqual([
      200,
      { result: null }
    ]);
    expect((await json('POST', '/call/clientReady'))[0]).toBe(200);
    // A call about no character is recorded in every character's record.
    expect(fake.records.at(-1)).toEqual({ session: '', text: 'POST /call/clientReady' });
  });

  it('says a handler that threw, with the channel', async () => {
    const [status, value] = await json('POST', '/call/startLoop', { args: ['thorn', 'x'] });
    expect(status).toBe(500);
    expect(value.error).toBe(`${Invoke.startLoop} failed: the loop is gone`);
    expect(fake.records).toEqual([
      { session: 'thorn', text: 'POST /call/startLoop' },
      {
        session: 'thorn',
        text: `refused POST /call/startLoop: ${Invoke.startLoop} failed: the loop is gone`
      }
    ]);
  });

  it('refuses a method there is none of, arguments that are no list, and a GET', async () => {
    expect((await json('POST', '/call/launchMissiles'))[0]).toBe(404);
    // A channel the client has and nothing here handles is refused the same way.
    expect((await json('POST', '/call/connect'))[0]).toBe(404);
    expect((await json('POST', '/call/getState', { args: 'thorn' }))[0]).toBe(400);
    expect((await json('GET', '/call/getState'))[0]).toBe(405);
    // Each call asked for and not made is in every character's record; the GET asked for none.
    expect(fake.records.map((record) => record.text)).toEqual([
      expect.stringContaining('refused POST /call/launchMissiles: There is no method'),
      expect.stringContaining('refused POST /call/connect: There is no method'),
      'refused POST /call/getState: Send {"args": [...]}.'
    ]);
    // A name the caller made up is clipped before it is written down.
    await json('POST', `/call/${'x'.repeat(500)}`);
    expect(fake.records.at(-1)?.text).not.toContain('x'.repeat(100));
  });
});
