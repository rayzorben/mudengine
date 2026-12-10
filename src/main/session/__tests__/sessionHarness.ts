import { afterEach, beforeEach, vi } from 'vitest';
import net from 'node:net';
import { SessionManager, type SessionDeps } from '../SessionManager';
import type { SessionSink } from '../SessionSink';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { WorldGraph } from '../../world/WorldGraph';
import { worldOf } from '../../world/__tests__/realmFile';
import type { StreamLine } from '../../../shared/types';
import type { AutomationSnapshot } from '../../../shared/automation';
import type { StandDown } from '../../automation/LoginAutomator';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { setTuning } from '../../app/tuning';

/**
 * What every `SessionManager.*.test.ts` shares: a real listening socket per
 * test, the sink that collects what a session publishes, and the waits.
 */
/**
 * These drive a real socket rather than a mocked client: framing sits directly
 * on top of the transport, and a chunk boundary landing inside a terminator is
 * exactly the case a mock would paper over.
 */
export let server: net.Server;
export let port: number;
/** Every session a test built, so each is disposed when the test ends. */
let built: SessionManager[] = [];

/**
 * Every socket the server has accepted, in order. A test that reconnects needs
 * the *second* one, so this is a list rather than a single latch.
 */
export let accepted: net.Socket[] = [];

/** Gives each test of the calling file its own listening socket, and disposes what it built. */
export function useSessionServer(): void {
  beforeEach(async () => {
    accepted = [];
    server = net.createServer((socket) => {
      socket.on('error', () => {});
      accepted.push(socket);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as net.AddressInfo).port;
  });

  afterEach(async () => {
    for (const session of built) session.dispose();
    built = [];
    for (const socket of accepted) socket.destroy();
    accepted = [];
    setTuning(DEFAULT_INTERNAL.tuning);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
}

/** The nth accepted socket, once it exists. */
export async function client(index = 0): Promise<net.Socket> {
  await until(() => accepted.length > index);
  return accepted[index]!;
}

/** The one place this file names the constructor: what a session is handed changes here. */
export function build(sink: SessionSink, deps?: SessionDeps): SessionManager {
  const session = new SessionManager(sink, deps);
  built.push(session);
  return session;
}

/**
 * A route under way, as the escape reads it: only a character the client is
 * taking somewhere runs (todo 03). For the tests about which way out, where a
 * real walk would send steps of its own into the wire under test.
 */
export function underWay(session: SessionManager): void {
  vi.spyOn(session, 'movement', 'get').mockReturnValue({
    kind: 'route',
    moving: true,
    resumable: false,
    onTrack: true
  });
}

export function collect(): {
  sink: SessionSink;
  lines: StreamLine[];
  notices: string[];
  traces: AutomationSnapshot[];
  raw: Buffer[];
  drops: Array<StandDown | null>;
} {
  const lines: StreamLine[] = [];
  const notices: string[] = [];
  const traces: AutomationSnapshot[] = [];
  const raw: Buffer[] = [];
  /** One entry per socket that went *unasked*. See `SessionSink.dropped`. */
  const drops: Array<StandDown | null> = [];
  return {
    lines,
    notices,
    traces,
    raw,
    drops,
    sink: {
      bytes: (payload) => raw.push(payload),
      data: () => {},
      line: (line) => lines.push(line),
      block: () => {},
      character: () => {},
      players: () => {},
      command: () => {},
      state: () => {},
      dropped: (why) => drops.push(why),
      redial: () => {},
      telnet: () => {},
      notice: (message) => notices.push(message),
      automation: (snapshot) => traces.push(snapshot)
    }
  };
}

/** Waits until `predicate` holds or the timeout elapses. */
export async function until(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Every sentence an escape says when it moves, one per rung of the ladder. */
export const RUNNING = [
  'session.safety.escapeUnfollowed',
  'session.safety.escapeRetrace',
  'session.safety.escapeDoublesBack',
  'session.safety.escapeKnown',
  'session.safety.escapePrinted'
];
/** Every sentence an escape says when it declines to move. */
export const NOT_RUNNING = [
  'session.safety.escapeNoExit',
  'session.safety.escapeOnlyBack.one',
  'session.safety.escapeOnlyBack.many',
  'session.safety.escapeStaying',
  'session.safety.escapeSwitchedOff'
];

/**
 * The trigger line has been read, and the client has had its chance to act.
 *
 * A negative assertion needs both halves, and a fixed sleep is only the second
 * of them: a status line the client never saw — a framing regression, a pattern
 * that stopped matching — passed as though the feature had correctly declined.
 * Waiting for the health figure to reach `character` proves the line landed.
 *
 * `publishLine` classifies, feeds and only then calls `act`, all in one
 * synchronous call, so observing the figure from a poll means the decision has
 * already been made or declined. The short settle after it covers anything
 * deferred a turn, and is a twelfth of the sleep it replaces.
 */
export async function settled(hp: number): Promise<void> {
  await until(() => built.at(-1)!.character.vitals.hp === hp);
  await new Promise((resolve) => setTimeout(resolve, 25));
}

/** A reader for everything the client has written to `socket` from here on. */
export function wire(socket: net.Socket): () => string {
  const chunks: Buffer[] = [];
  socket.on('data', (chunk) => chunks.push(chunk));
  return () => Buffer.concat(chunks).toString('latin1');
}

/**
 * Automation on and quiet: no idle tick, no login script, no rules, no `abil`
 * on entry. What reaches the command queue is then what the module under test
 * decided, and a new default-on automation is kept out of every test that
 * builds on this in one place. A probe these hosts never answer holds one of
 * the queue's three slots until its three-second lapse.
 */
export const quiet: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
  asks: { ...DEFAULT_CONFIG.automation.asks, abilities: false },
  onEnterRealm: [],
  rules: []
};

/**
 * The three-room world the retreat and death tests place a character in: the
 * lair at 1/3, the road at 1/2 and the haven at 1/1, in a line.
 */
export function haven(): WorldGraph {
  return worldOf([
    { m: 1, r: 1, n: 'Haven Hall', x: { n: { m: 1, r: 2 } } },
    { m: 1, r: 2, n: 'Middle Road', x: { s: { m: 1, r: 1 }, n: { m: 1, r: 3 } } },
    // `d` is a text exit: walked as `go manhole`, never as `d` (todo 105).
    {
      m: 1,
      r: 3,
      n: 'Rat Lair',
      x: { s: { m: 1, r: 2 }, d: { m: 1, r: 4, i: 'Text: go manhole, go man, enter manhole' } }
    },
    { m: 1, r: 4, n: 'Sewer', x: { u: { m: 1, r: 3 } } }
  ]);
}
