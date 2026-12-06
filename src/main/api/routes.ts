/**
 * The control API's routes: what each request reads or does, apart from HTTP.
 *
 * Everything a window can do is reached through the handler a window's call
 * reaches (`HandlerTable`), so a call made here is recorded, refused and
 * answered as a window's is. The routes beside `/call` are the common
 * questions asked plainly; `apiHelp.ts` describes each to whoever asks.
 */
import fs from 'node:fs/promises';
import type { Readable } from 'node:stream';

import { parse } from 'yaml';

import type { AppConfig } from '../../shared/config';
import { DEFAULT_CONFIG } from '../../shared/config';
import { clip, type DebugRecord } from '../../shared/debug';
import { namedWrites, type LayerWrite } from '../../shared/extensions';
import { Invoke, Send, type ProfileSummary } from '../../shared/ipc';
import { sameKind } from '../../shared/saneDefaults';
import type { StreamLine } from '../../shared/types';
import { errorMessage, isRecord, valueAt } from '../../shared/values';
import { tuning } from '../app/tuning';
import type { Caller } from '../host/Host';
import type { HandlerTable } from '../peers/relayTransport';
import { apiHelp } from './apiHelp';
import ipcSource from '../../shared/ipc.ts?raw';
import { findLog, listLogs, readLog, type LogKind } from './logFiles';
import { guideOf } from './settingsGuide';

/** What the routes need of the client. */
export interface ApiClient {
  readonly handlers: HandlerTable;
  /** The settings every character inherits. */
  settings(): AppConfig;
  /** A character's settings as it plays with them, or null where there is no such character. */
  settingsOf(id: string): AppConfig | null;
  /** The character's own settings file, or null where it has none. */
  ownFile(id: string): string | null;
  /** Writes settings under `automation` into the character's file; the refusal, or null. */
  writeSettings(id: string, writes: readonly LayerWrite[]): string | null;
  logDirectory(): string;
  /** The annotated options template's path. */
  template(): string;
  /** Into the activity record, as `api`; `''` reaches every session's. */
  record(session: string, text: string): void;
  /** The loaded session a value names, or `''`. */
  sessionNamed(candidate: unknown): string;
}

export interface ApiRequest {
  method: string;
  /** The path's parts, decoded. */
  path: readonly string[];
  query: URLSearchParams;
  /** The body as JSON, or null where there was none. */
  body: unknown;
  /** `http://host:port` as the caller reached it, for the help page's examples. */
  base: string;
}

export type ApiAnswer =
  | { kind: 'json'; status: number; value: unknown }
  | { kind: 'text'; status: number; type: string; text: string }
  | { kind: 'stream'; type: string; bytes: number | null; stream: Readable };

const TEXT = 'text/plain; charset=utf-8';
const YAML = 'application/yaml; charset=utf-8';

const LOG_KINDS: readonly LogKind[] = ['session', 'activity', 'capture', 'other'];

/** What a password reads as: that there is one, never what it is. */
const PASSWORD_SET = '(set)';

/** How much of a name the caller made up is written into the record and the refusal. */
const NAME_MOST = 80;

/** A caller no window claims: nothing is pushed back to it. */
const NOBODY: Caller = { windowId: -1, send: () => undefined };

const json = (value: unknown, status = 200): ApiAnswer => ({ kind: 'json', status, value });
const refuse = (status: number, error: string, more: Record<string, unknown> = {}): ApiAnswer =>
  json({ error, ...more }, status);

/** A copy with every `password` reading only whether one is set. */
export function withoutPasswords(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutPasswords);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, part]) => [
      key,
      key === 'password' && typeof part === 'string'
        ? part.length > 0
          ? PASSWORD_SET
          : ''
        : withoutPasswords(part)
    ])
  );
}

/** A method name or a channel, as the handler table knows it; null for neither. */
export function channelNamed(name: string): { kind: 'invoke' | 'send'; channel: string } | null {
  const tables = [
    ['invoke', Invoke],
    ['send', Send]
  ] as const;
  for (const [kind, table] of tables) {
    const channels: Record<string, string> = table;
    if (Object.hasOwn(channels, name)) return { kind, channel: channels[name]! };
    if (Object.values(channels).includes(name)) return { kind, channel: name };
  }
  return null;
}

/** A whole number a query states, at least `least`; the fallback where it states none. */
function count(value: string | null, fallback: number | null, least: number): number | null {
  if (value === null) return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= least ? n : fallback;
}

export class ApiRoutes {
  constructor(private readonly client: ApiClient) {}

  /** A window's call, made from here; throws where the channel has no handler. */
  private async call<T>(channel: string, ...args: unknown[]): Promise<T> {
    const handler = this.client.handlers.handler('invoke', channel);
    if (handler === undefined) throw new Error(`Nothing answers ${channel}.`);
    return (await handler(NOBODY, ...args)) as T;
  }

  /** The character a request names by id or name, or the refusal. */
  private async character(named: string): Promise<ProfileSummary | ApiAnswer> {
    const all = await this.call<ProfileSummary[]>(Invoke.listProfiles);
    const wanted = named.toLowerCase();
    const byId = all.filter((each) => each.id.toLowerCase() === wanted);
    const found = byId.length > 0 ? byId : all.filter((each) => each.name.toLowerCase() === wanted);
    if (found.length === 1) return found[0]!;
    const ids = (found.length > 0 ? found : all).map((each) => each.id);
    return found.length === 0
      ? refuse(404, `No character is called "${named}".`, { characters: ids })
      : refuse(409, `More than one character is called "${named}". Use an id.`, {
          characters: ids
        });
  }

  async answer(request: ApiRequest): Promise<ApiAnswer> {
    const [first, ...rest] = request.path;
    switch (first) {
      case undefined:
        return request.method === 'GET'
          ? { kind: 'text', status: 200, type: TEXT, text: apiHelp(request.base) }
          : refuse(405, 'GET /');
      case 'characters':
        return this.characters(request, rest);
      case 'settings':
        return this.settings(request, rest);
      case 'logs':
        return this.logs(request, rest);
      case 'channels':
        return this.channels(request, rest);
      case 'call':
        return this.callNamed(request, rest);
      default:
        return refuse(404, `There is no /${first}. GET / lists what there is.`);
    }
  }

  private async characters(request: ApiRequest, rest: readonly string[]): Promise<ApiAnswer> {
    const [named, part, ...more] = rest;
    if (named === undefined) {
      if (request.method !== 'GET') return refuse(405, 'GET /characters');
      const all = await this.call<ProfileSummary[]>(Invoke.listProfiles);
      const rows = all.map(async (each) => ({
        id: each.id,
        name: each.name,
        realm: each.serverName,
        target: each.target,
        loaded: each.loaded,
        connection: each.loaded ? await this.call(Invoke.getState, each.id) : null
      }));
      return json({ characters: await Promise.all(rows) });
    }
    const found = await this.character(named);
    if ('kind' in found) return found;
    if (more.length > 0) return refuse(404, 'There is no such route. GET / lists what there is.');
    const { id } = found;
    const route = `${request.method} ${part ?? ''}`;
    switch (route) {
      case 'GET ':
        return json(await this.now(found));
      case 'GET settings':
        return json({
          resolved: withoutPasswords(this.client.settingsOf(id)),
          own: withoutPasswords(this.own(id))
        });
      case 'PATCH settings':
        return this.patch(id, request.body);
      case 'GET screen': {
        if (!found.loaded) return this.notLoaded(id);
        const lines = await this.call<StreamLine[]>(Invoke.getLines, id);
        const last = count(request.query.get('last'), tuning().api.screenLines, 1)!;
        return json({ lines: lines.slice(-last) });
      }
      case 'GET debug': {
        if (!found.loaded) return this.notLoaded(id);
        const since = count(request.query.get('since'), -1, 0)!;
        const trace = await this.call<{ records: DebugRecord[]; dropped: number }>(
          Invoke.getDebug,
          id
        );
        return json({
          records: trace.records.filter((record) => record.seq > since),
          dropped: trace.dropped
        });
      }
      case 'POST command':
        return this.command(found, request.body);
      default:
        return refuse(404, 'There is no such route. GET / lists what there is.');
    }
  }

  private notLoadedText(id: string): string {
    return `${id} is not loaded. POST /call/loadProfile with {"args":["${id}"]}.`;
  }

  private notLoaded(id: string): ApiAnswer {
    return refuse(409, this.notLoadedText(id));
  }

  /** One character as it stands; a part only a loaded character has is null. */
  private async now(found: ProfileSummary): Promise<unknown> {
    const { id, loaded } = found;
    const ask = <T>(channel: string): Promise<T | null> =>
      loaded ? this.call<T>(channel, id) : Promise.resolve(null);
    const [connection, character, automation, walk] = await Promise.all([
      ask(Invoke.getState),
      ask(Invoke.getCharacter),
      ask(Invoke.getAutomation),
      ask(Invoke.getWalk)
    ]);
    const { name, serverName: realm } = found;
    return { id, name, realm, loaded, connection, character, automation, walk };
  }

  /** What the character's own file states, parsed; null where it has none or it does not parse. */
  private own(id: string): unknown {
    const text = this.client.ownFile(id);
    if (text === null) return null;
    try {
      return parse(text) as unknown;
    } catch {
      // The settings screen says a file does not parse; here it states nothing readable.
      return null;
    }
  }

  private patch(id: string, body: unknown): ApiAnswer {
    const refused = (error: string, more?: Record<string, unknown>): ApiAnswer =>
      this.refusedChange(id, 400, 'PATCH settings', error, more);
    if (!isRecord(body) || Object.keys(body).length === 0) {
      return refused('Send an object of setting paths and values.');
    }
    const writes: LayerWrite[] = [];
    for (const [named, value] of Object.entries(body)) {
      const [head, ...path] = named.split('.');
      const shown = clip(named, NAME_MOST);
      if (head !== 'automation' || path.length === 0) {
        return refused(
          `${shown} is not under "automation". Save it as a form: POST /call/saveProfile.`
        );
      }
      const shipped = valueAt(DEFAULT_CONFIG.automation, path);
      if (shipped !== undefined && !sameKind(shipped, value)) {
        return refused(`${shown} is not the kind of value the setting holds.`, { shipped });
      }
      writes.push([path, value]);
    }
    const before = this.client.settingsOf(id)?.automation;
    this.client.record(id, `PATCH settings ${namedWrites(writes)}`);
    // The editor's refusal, a setting the client does not have among them, is recorded where it is made.
    const unwritten = this.client.writeSettings(id, writes);
    if (unwritten !== null) return refuse(400, unwritten);
    const after = this.client.settingsOf(id)?.automation;
    return json({
      changed: writes.map(([path]) => ({
        path: ['automation', ...path].join('.'),
        before: valueAt(before, path) ?? null,
        after: valueAt(after, path) ?? null
      }))
    });
  }

  private async command(found: ProfileSummary, body: unknown): Promise<ApiAnswer> {
    const { id } = found;
    const line = isRecord(body) ? body['line'] : undefined;
    if (typeof line !== 'string') {
      return this.refusedChange(id, 400, 'POST command', 'Send {"line": "the command"}.');
    }
    if (!found.loaded) {
      return this.refusedChange(id, 409, 'POST command', this.notLoadedText(id));
    }
    // The command itself is recorded as sent, with its source, once the queue takes it.
    this.client.record(id, `POST command (${line.length} chars)`);
    const taken = await this.call<boolean>(Invoke.ask, id, line);
    return taken
      ? json({ sent: true })
      : this.refusedChange(
          id,
          409,
          'POST command',
          `${id} did not take it: not connected, or not one printable line.`
        );
  }

  /** A change that was asked for and not made: said in the record, then answered. */
  private refusedChange(
    session: string,
    status: number,
    what: string,
    error: string,
    more?: Record<string, unknown>
  ): ApiAnswer {
    this.client.record(session, `refused ${what}: ${error}`);
    return refuse(status, error, more);
  }

  private async settings(request: ApiRequest, rest: readonly string[]): Promise<ApiAnswer> {
    if (request.method !== 'GET') return refuse(405, 'GET /settings');
    switch (rest.join('/')) {
      case '':
        return json(withoutPasswords(this.client.settings()));
      case 'guide': {
        const template = await fs.readFile(this.client.template(), 'utf8');
        return json({ settings: guideOf(template, request.query.get('under') ?? '') });
      }
      case 'template':
        return {
          kind: 'text',
          status: 200,
          type: YAML,
          text: await fs.readFile(this.client.template(), 'utf8')
        };
      default:
        return refuse(404, 'There is no such route. GET / lists what there is.');
    }
  }

  private async logs(request: ApiRequest, rest: readonly string[]): Promise<ApiAnswer> {
    if (request.method !== 'GET') return refuse(405, 'GET /logs');
    const directory = this.client.logDirectory();
    const { query } = request;
    if (rest.length === 0) {
      const kind = query.get('kind');
      if (kind !== null && !LOG_KINDS.includes(kind as LogKind)) {
        return refuse(400, `kind is one of ${LOG_KINDS.join(', ')}.`);
      }
      const files = await listLogs(directory, {
        character: query.get('character'),
        kind: kind as LogKind | null,
        since: query.get('since')
      });
      return json({ directory, files });
    }
    const name = rest.join('/');
    let found: Awaited<ReturnType<typeof findLog>>;
    try {
      found = await findLog(directory, name);
    } catch (error) {
      return refuse(404, `${name} could not be read: ${errorMessage(error)}`);
    }
    if (found === null) return refuse(404, `There is no log file ${name}. GET /logs lists them.`);
    const tail = count(query.get('tail'), null, 0);
    if (query.has('tail') && tail === null) return refuse(400, 'tail is a whole number of lines.');
    const contains = query.get('contains');
    const whole = contains === null && tail === null;
    return {
      kind: 'stream',
      type: TEXT,
      bytes: whole ? found.bytes : null,
      stream: readLog(found.file, { contains, tail }) as Readable
    };
  }

  private channels(request: ApiRequest, rest: readonly string[]): ApiAnswer {
    if (request.method !== 'GET') return refuse(405, 'GET /channels');
    switch (rest.join('/')) {
      case '':
        return json({ invoke: Invoke, send: Send });
      case 'source':
        return { kind: 'text', status: 200, type: TEXT, text: ipcSource };
      default:
        return refuse(404, 'There is no such route. GET / lists what there is.');
    }
  }

  private async callNamed(request: ApiRequest, rest: readonly string[]): Promise<ApiAnswer> {
    if (request.method !== 'POST') return refuse(405, 'POST /call/METHOD');
    const name = rest.join('/');
    const found = channelNamed(name);
    const handler =
      found === null ? undefined : this.client.handlers.handler(found.kind, found.channel);
    const what = `POST /call/${clip(name, NAME_MOST)}`;
    if (found === null || handler === undefined) {
      return this.refusedChange(
        '',
        404,
        what,
        `There is no method or channel "${clip(name, NAME_MOST)}". GET /channels lists them.`
      );
    }
    const { body } = request;
    const args: unknown = Array.isArray(body) ? body : isRecord(body) ? (body['args'] ?? []) : [];
    if (!Array.isArray(args)) return this.refusedChange('', 400, what, 'Send {"args": [...]}.');
    const session = this.client.sessionNamed(args[0]);
    // Its arguments are recorded by the call itself, summarised (`recordingTransport`).
    this.client.record(session, what);
    try {
      const result: unknown = await handler(NOBODY, ...(args as unknown[]));
      return json({ result: result ?? null });
    } catch (error) {
      return this.refusedChange(
        session,
        500,
        what,
        `${found.channel} failed: ${errorMessage(error)}`
      );
    }
  }
}
