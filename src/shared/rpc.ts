/**
 * The web transport's wire: what a browser tab and the client say to each
 * other over one WebSocket.
 *
 * The desktop client carries `IpcApi` over Electron's IPC, and the preload is
 * the bridge. In web mode the same contract — the same `Send`, `Invoke` and
 * `Push` channels, the same payloads — crosses a socket instead, and this is
 * the envelope it crosses in. Deliberately tiny: a message names its kind, its
 * channel and its arguments, and nothing else, so the two bridges (`preload/
 * index.ts` and `renderer/src/lib/webBridge.ts`) can be the same object literal
 * over two carriers and `ipc-wiring.test.ts` can hold both to the one list.
 *
 * Parsed, never trusted, in both directions: a browser tab is a client like
 * any other and a server is a peer like any other, and `asRpcRequest` /
 * `asRpcOutbound` return the typed message or `null` — the rule `asRoute` and
 * `asConnectionTarget` already keep at the boundary where bytes become calls.
 *
 * A tab outlives its socket (`main/host/web/link.ts`): what the client sends
 * is numbered (`n`) and held until the tab acknowledges it (`RpcAck`), what
 * the tab sends is numbered (`q`) and taken once, and a tab that dials again
 * names itself (`RpcHello`) and is sent what it missed (`RpcWelcome`).
 *
 * Dependency-free, like everything in `src/shared/`, but for `ipc.ts`'s names.
 */
import { Push } from './ipc';
import { isCount } from './values';

/** Where the socket is upgraded, under whatever origin the client is served from. */
export const RPC_PATH = '/ws';

/**
 * Where a tab POSTs a file from the viewer's machine, and the header naming
 * it (URI-encoded). The answer is `{ file }`, the path stored under the home.
 */
export const UPLOAD_PATH = '/upload';
export const UPLOAD_NAME_HEADER = 'x-mudengine-upload';

/** A tab gave a socket up as dead; the client keeps the tab for it to come back. */
export const GAVE_UP = 4000;
/** The page is going away; the client lets the tab go at once. */
export const PAGE_CLOSED = 4001;
/**
 * A patch did not fit what the tab held, which only a fault can cause; the
 * client lets the tab go, so its next hello starts the window over whole.
 */
export const PATCH_UNFIT = 4002;
/** A WebSocket close reason carries at most 123 bytes; this many printable ASCII characters keep under it. */
export const CLOSE_REASON_CHARS = 120;

/** A fire-and-forget call: `Send.*`. `q` numbers it among everything the tab sends. */
export interface RpcSend {
  k: 'send';
  q: number;
  c: string;
  a: unknown[];
}

/** A request that wants an answer: `Invoke.*`. */
export interface RpcInvoke {
  k: 'invoke';
  q: number;
  id: number;
  c: string;
  a: unknown[];
}

export type RpcRequest = RpcSend | RpcInvoke;

/**
 * The first thing a tab says on a socket: the tab it was (`tab` and its
 * `key`, both null on its first socket) and the last message it has.
 */
export interface RpcHello {
  k: 'hello';
  tab: number | null;
  key: string | null;
  last: number;
}

/** The tab has every message up to `n`; the client may stop holding them. */
export interface RpcAck {
  k: 'ack';
  n: number;
}

/**
 * How the tab has fared since its last report, sent every `webReportMs` and
 * written to `logs/web.log`: what the player felt is in the browser, where
 * the client cannot see it. Times are milliseconds.
 */
export interface TabHealthFigures {
  /** What this report covers. */
  periodMs: number;
  visible: boolean;
  /** Main-thread tasks over 50 ms (the browser's long tasks). */
  longTasks: number;
  longTaskMs: number;
  longestTaskMs: number;
  /** Keys pressed, those over 100 ms from press to paint, and the slowest. */
  keys: number;
  slowKeys: number;
  slowestKeyMs: number;
  /**
   * Keys drawn ahead and echoed back by the realm, their total and slowest
   * round trip from drawn to echoed. Only keys local echo drew are timed:
   * none while it is off or away from a prompt.
   */
  echoes: number;
  echoMs: number;
  slowestEchoMs: number;
  /** The most a one-second timer ran late: the thread was busy or paused. */
  timerLagMs: number;
  /**
   * Times the page's thread was held 50 ms or more while the tab was in
   * front, their total and the longest, read off a short timer running late.
   * Firefox and Safari have no long-task observer, so `longTasks` is always 0
   * there and this is the figure that says whether the window blocked.
   */
  stalls: number;
  stallMs: number;
  longestStallMs: number;
  /** Each socket that closed, as `code@seconds into the period`. */
  closes: string[];
  /** Time with no linked socket, comebacks as the same window, and new windows. */
  downMs: number;
  resumes: number;
  renewals: number;
  /** Messages taken and their characters. */
  frames: number;
  chars: number;
}

/** The most closes one report lists, and the longest each may be. */
export const REPORT_CLOSES = 50;
export const REPORT_CLOSE_CHARS = 40;

export interface RpcReport extends TabHealthFigures {
  k: 'report';
}

/** The longest a crash's message, stack or component list may be, each. */
export const CRASH_CHARS = 4000;

/**
 * The tab drew its error screen: what threw, where, and in which components,
 * for `logs/web.log`. A phone's console is out of reach, and a crash only it
 * showed (Ray, 2026-12-05: `c2 is not a function` every other screen) left
 * nothing to find the cause by.
 */
export interface RpcCrash {
  k: 'crash';
  message: string;
  stack: string;
  components: string;
}

export type RpcInbound = RpcRequest | RpcHello | RpcAck | RpcReport | RpcCrash;

/** An invoke answered. */
export interface RpcResult {
  k: 'reply';
  id: number;
  r: unknown;
}

/** An invoke refused: the handler threw, or nothing handles the channel. */
export interface RpcFailure {
  k: 'reply';
  id: number;
  e: string;
}

export type RpcReply = RpcResult | RpcFailure;

/** Main speaking first: `Push.*`. */
export interface RpcPush {
  k: 'push';
  c: string;
  p: unknown;
}

/** What main says to a tab, before it is numbered for the wire. */
export type RpcOutbound = RpcReply | RpcPush;

/**
 * A push sent as what changed (`main/host/web/patches.ts`): the top-level
 * fields of `s`'s payload that differ from the last one this tab was sent on
 * `c`, and those it no longer has. A changed record or array may go as what
 * changed in it (`deep`). The tab puts the payload back together.
 */
export interface RpcPatch {
  k: 'patch';
  c: string;
  s: string;
  set: Record<string, unknown>;
  deep: Record<string, RpcFieldPatch>;
  drop: string[];
}

/**
 * What changed inside one field: a record's members, set whole, patched in
 * turn or gone; or an array's `keep` items after its first `skip` kept and
 * `tail` after them, so a list trimmed at its head as it grows (the samples
 * at their cap) is still sent as its new end. The tally's experience samples were 24 KB of every character patch,
 * re-sent on each blow (2026-10-29 UTC). A list kept newest first is `head`
 * and then its first `keep` items: the commands sent, 60 to a character, were
 * 6 KB of an automation patch on every command, a quarter of what a tab was
 * sent (2026-12-03, a tab watched on the hosted client).
 */
export type RpcFieldPatch =
  | {
      k: 'fields';
      set: Record<string, unknown>;
      deep: Record<string, RpcFieldPatch>;
      drop: string[];
    }
  | { k: 'tail'; skip: number; keep: number; tail: unknown[] }
  | { k: 'head'; head: unknown[]; keep: number };

/** How deep a field patch may go: a field, its members, and an array among them. */
export const PATCH_DEPTH = 2;

/**
 * The pushes sent to a browser tab as patches: each a whole state per character, mostly unchanged.
 * The players book is one record per player seen, 40 to 75 KB on a busy realm and pushed whenever
 * one player's record changes (2026-11-02, `logs/web.log` on the hosted client: 1 to 2 MB a minute).
 * The walk is the rooms ahead, by id and by name, and its estimate: about 4 KB at every step of
 * every character (2026-12-24, 0.5 to 1 MB a minute to one tab), where a step takes one room off.
 */
export const PATCHED_PUSHES: ReadonlySet<string> = new Set([
  Push.character,
  Push.automation,
  Push.players,
  Push.walk
]);

/** A message as it crosses: `n` is its place among everything sent to the tab. */
export type RpcNumbered = (RpcOutbound | RpcPatch) & { n: number };

/**
 * The answer to a hello. `resumed` is the same window brought up to date, its
 * missed messages following; otherwise the tab is a new window to main and
 * holds nothing it had. `got` is the last request taken.
 */
export interface RpcWelcome {
  k: 'welcome';
  tab: number;
  key: string;
  resumed: boolean;
  got: number;
  /** The client's build (`buildId`): a page holding another build's code loads this one. */
  build: string | null;
}

/**
 * The client is still there, sent to every tab each ping sweep. A browser
 * answers a WebSocket ping without telling the page, and a socket a sleep or
 * a network change killed can look open to the tab for minutes; a tab that
 * has heard nothing for two beats (`next` is the gap to the next one) dials
 * again. `got` is the last request taken.
 */
export interface RpcBeat {
  k: 'beat';
  next: number;
  got: number;
}

/**
 * A piece of a message too long to send whole (`rpcParts.ts`): `t` is the
 * next of its JSON text, without `n`, and the last part says `more: false`.
 * The message takes the last part's `n`.
 */
export interface RpcPart {
  k: 'part';
  n: number;
  t: string;
  more: boolean;
}

export type RpcFrame = RpcNumbered | RpcPart | RpcWelcome | RpcBeat;

const CHANNEL = /^[a-z][a-z0-9:-]{0,63}$/;

function isChannel(value: unknown): value is string {
  return typeof value === 'string' && CHANNEL.test(value);
}

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** What a browser tab may say. */
export function asRpcInbound(value: unknown): RpcInbound | null {
  if (!isRecord(value)) return null;
  if (value['k'] === 'hello') {
    const { tab, key, last } = value;
    if (!isCount(last)) return null;
    if (tab === null && key === null) return { k: 'hello', tab: null, key: null, last };
    if (!isId(tab) || typeof key !== 'string' || key.length === 0) return null;
    return { k: 'hello', tab, key, last };
  }
  if (value['k'] === 'ack') return isCount(value['n']) ? { k: 'ack', n: value['n'] } : null;
  if (value['k'] === 'report') return asReport(value);
  if (value['k'] === 'crash') return asCrash(value);
  if (!isId(value['q']) || !isChannel(value['c']) || !Array.isArray(value['a'])) return null;
  if (value['k'] === 'send') return { k: 'send', q: value['q'], c: value['c'], a: value['a'] };
  if (value['k'] === 'invoke' && isId(value['id'])) {
    return { k: 'invoke', q: value['q'], id: value['id'], c: value['c'], a: value['a'] };
  }
  return null;
}

const REPORT_COUNTS = [
  'periodMs',
  'longTasks',
  'longTaskMs',
  'longestTaskMs',
  'keys',
  'slowKeys',
  'slowestKeyMs',
  'echoes',
  'echoMs',
  'slowestEchoMs',
  'timerLagMs',
  'stalls',
  'stallMs',
  'longestStallMs',
  'downMs',
  'resumes',
  'renewals',
  'frames',
  'chars'
] as const satisfies ReadonlyArray<keyof TabHealthFigures>;

/** A figure a browser measured: finite and not negative; the caller rounds it. */
function isMeasure(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function asReport(value: Record<string, unknown>): RpcReport | null {
  const closes = value['closes'];
  if (typeof value['visible'] !== 'boolean' || !Array.isArray(closes)) return null;
  if (closes.length > REPORT_CLOSES) return null;
  if (!closes.every((close) => typeof close === 'string' && close.length <= REPORT_CLOSE_CHARS)) {
    return null;
  }
  const counts: Partial<Record<(typeof REPORT_COUNTS)[number], number>> = {};
  for (const name of REPORT_COUNTS) {
    const measured = value[name];
    if (!isMeasure(measured)) return null;
    counts[name] = Math.round(measured);
  }
  return {
    k: 'report',
    ...(counts as Record<(typeof REPORT_COUNTS)[number], number>),
    visible: value['visible'],
    closes: closes as string[]
  };
}

function asCrash(value: Record<string, unknown>): RpcCrash | null {
  const { message, stack, components } = value;
  const fits = (text: unknown): text is string =>
    typeof text === 'string' && text.length <= CRASH_CHARS;
  if (!fits(message) || !fits(stack) || !fits(components)) return null;
  return { k: 'crash', message, stack, components };
}

/** What the client may say back. */
export function asRpcFrame(value: unknown): RpcFrame | null {
  if (!isRecord(value)) return null;
  if (value['k'] === 'welcome') {
    const { tab, key, resumed, got, build } = value;
    if (!isId(tab) || typeof key !== 'string' || typeof resumed !== 'boolean' || !isCount(got)) {
      return null;
    }
    if (build !== null && typeof build !== 'string') return null;
    return { k: 'welcome', tab, key, resumed, got, build };
  }
  if (value['k'] === 'beat') {
    const { next, got } = value;
    if (typeof next !== 'number' || !Number.isFinite(next) || next <= 0 || !isCount(got)) {
      return null;
    }
    return { k: 'beat', next, got };
  }
  const n = value['n'];
  if (!isId(n)) return null;
  if (value['k'] === 'part') {
    const { t, more } = value;
    return typeof t === 'string' && typeof more === 'boolean' ? { k: 'part', n, t, more } : null;
  }
  if (value['k'] === 'patch') {
    const { c, s } = value;
    const fields = asTopPatch(value);
    if (!isChannel(c) || typeof s !== 'string' || fields === null) return null;
    return { k: 'patch', n, c, s, ...fields };
  }
  if (value['k'] === 'push') {
    if (!isChannel(value['c'])) return null;
    return { k: 'push', n, c: value['c'], p: value['p'] };
  }
  if (value['k'] === 'reply' && isId(value['id'])) {
    if (typeof value['e'] === 'string') return { k: 'reply', n, id: value['id'], e: value['e'] };
    return { k: 'reply', n, id: value['id'], r: value['r'] };
  }
  return null;
}

/**
 * The `set`, `deep` and `drop` of a whole payload's patch off the wire, a
 * tab's (`RpcPatch`) or a peer sheet's (`peers.ts`), or null where they do
 * not read.
 */
export function asTopPatch(
  value: Record<string, unknown>
): Pick<RpcPatch, 'set' | 'deep' | 'drop'> | null {
  const fields = asFieldPatch({ ...value, k: 'fields' }, PATCH_DEPTH + 1);
  if (fields === null || fields.k !== 'fields') return null;
  return { set: fields.set, deep: fields.deep, drop: fields.drop };
}

/** A field patch off the wire, or null where it is not one, or nests past `depth`. */
function asFieldPatch(value: unknown, depth: number): RpcFieldPatch | null {
  if (!isRecord(value) || depth <= 0) return null;
  if (value['k'] === 'tail') {
    const { skip, keep, tail } = value;
    if (!isCount(skip) || !isCount(keep) || !Array.isArray(tail)) return null;
    return { k: 'tail', skip, keep, tail };
  }
  if (value['k'] === 'head') {
    const { head, keep } = value;
    if (!Array.isArray(head) || !isCount(keep)) return null;
    return { k: 'head', head, keep };
  }
  if (value['k'] !== 'fields') return null;
  const { set, deep, drop } = value;
  if (!isRecord(set) || !isRecord(deep) || !Array.isArray(drop)) return null;
  if (!drop.every((field) => typeof field === 'string')) return null;
  const nested: Record<string, RpcFieldPatch> = {};
  for (const [field, inner] of Object.entries(deep)) {
    const read = asFieldPatch(inner, depth - 1);
    if (read === null) return null;
    nested[field] = read;
  }
  return { k: 'fields', set, deep: nested, drop: drop as string[] };
}

/**
 * The arguments as JSON will carry them.
 *
 * Electron's IPC is a structured clone, so an optional parameter left out
 * arrives as `undefined` and a handler asking `target === undefined` reads it
 * as absent. JSON has no `undefined`: it becomes `null` inside an array, and
 * the same handler would then parse `null` as a target and refuse it. Every
 * optional parameter in `IpcApi` is a trailing one, so dropping the trailing
 * `undefined`s is what keeps the two carriers meaning the same thing.
 */
export function trimArgs(args: readonly unknown[]): unknown[] {
  let end = args.length;
  while (end > 0 && args[end - 1] === undefined) end -= 1;
  return args.slice(0, end);
}
