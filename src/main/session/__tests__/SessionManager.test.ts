import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import iconv from 'iconv-lite';

import { editorInput } from '../editorInput';
import { IDLE_FLUSH_MS, SessionManager, type SessionDeps } from '../SessionManager';
import { MarkBook } from '../MarkBook';
import { Marks } from '../Marks';
import type { TimedChunk } from '../../../shared/stamps';
import type { SessionSink } from '../SessionSink';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { type RetreatConfig } from '../../../shared/safety';
import { WorldGraph } from '../../world/WorldGraph';
import { worldOf } from '../../world/__tests__/realmFile';
import { t } from '../../app/i18n';
import { personStop } from '../../automation/personStop';
import { composes } from '../../app/copyMatch';
import { escapeRegExp } from '../../../shared/regex';
import { PlayerBook } from '../../world/PlayerBook';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { ABANDON_MS } from '../TerminalFeed';
import type { StreamLine } from '../../../shared/types';
import type { AutomationSnapshot } from '../../../shared/automation';
import type { CharacterState } from '../../../shared/character';
import type { StandDown } from '../../automation/LoginAutomator';
import { NO_REALM_PLAYERS, type PlayerRegistry } from '../../../shared/players';
import { isCash, type Find, type RealmFinds, type Sighting } from '../../../shared/finds';
import type { RealmShops, Shelf } from '../../../shared/shops';
import type { FightSink, MeasureAsk, MeasuredOutput } from '../../../shared/fights';
import type { HuntingAdvice, KeptSpeed, MeasuredRate, SpotMob } from '../../../shared/hunting';
import type { MobRule } from '../../../shared/mobRules';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { setTuning, tuning } from '../../app/tuning';
import type { RewriteDesign } from '../../../shared/rewrites';
import type { RewritesUiConfig } from '../../../shared/config';
import { stoppedBefore, type Route } from '../../../shared/world';
import type { ExtensionSessionHost } from '../../extensions/api';
import type { Errands } from '../Errands';
import { NO_LORE } from '../../../shared/lore';
import { SPAWNS_VERSION, type LearnedSpawns } from '../../../shared/spawns';
import type { QuestWatched } from '../../../shared/quests';
import { NO_RECORD, type CharacterRecord, type KeptRoom } from '../../../shared/belongings';
import { NOTHING_WATCHED } from '../../../shared/questWatched';
import { NOTHING_UNDERWAY, type Underway } from '../../../shared/underway';
import { SHIPPED_WORLD_LABEL } from '../../../shared/worlds';
import { NO_PEER_GRANT } from '../../../shared/peerGrant';
import type { SharedSheet } from '../../../shared/peers';
import { afflicted, sharedSheet } from '../../../shared/__tests__/sharedSheets';

/**
 * These drive a real socket rather than a mocked client: framing sits directly
 * on top of the transport, and a chunk boundary landing inside a terminator is
 * exactly the case a mock would paper over.
 */
let server: net.Server;
let port: number;
let manager: SessionManager | null = null;

/**
 * Every socket the server has accepted, in order. A test that reconnects needs
 * the *second* one, so this is a list rather than a single latch.
 */
let accepted: net.Socket[] = [];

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
  manager?.dispose();
  manager = null;
  for (const socket of accepted) socket.destroy();
  accepted = [];
  setTuning(DEFAULT_INTERNAL.tuning);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** The nth accepted socket, once it exists. */
async function client(index = 0): Promise<net.Socket> {
  await until(() => accepted.length > index);
  return accepted[index]!;
}

/** The one place this file names the constructor: what a session is handed changes here. */
function build(sink: SessionSink, deps?: SessionDeps): SessionManager {
  return new SessionManager(sink, deps);
}

/**
 * A route under way, as the escape reads it: only a character the client is
 * taking somewhere runs (todo 03). For the tests about which way out, where a
 * real walk would send steps of its own into the wire under test.
 */
function underWay(session: SessionManager): void {
  vi.spyOn(session, 'movement', 'get').mockReturnValue({
    kind: 'route',
    moving: true,
    resumable: false,
    onTrack: true
  });
}

function collect(): {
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
async function until(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Every sentence an escape says when it moves, one per rung of the ladder. */
const RUNNING = [
  'session.safety.escapeUnfollowed',
  'session.safety.escapeRetrace',
  'session.safety.escapeDoublesBack',
  'session.safety.escapeKnown',
  'session.safety.escapePrinted'
];
/** Every sentence an escape says when it declines to move. */
const NOT_RUNNING = [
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
async function settled(hp: number): Promise<void> {
  await until(() => manager!.character.vitals.hp === hp);
  await new Promise((resolve) => setTimeout(resolve, 25));
}

/** A reader for everything the client has written to `socket` from here on. */
function wire(socket: net.Socket): () => string {
  const chunks: Buffer[] = [];
  socket.on('data', (chunk) => chunks.push(chunk));
  return () => Buffer.concat(chunks).toString('latin1');
}

/**
 * Automation on and quiet: no idle tick, no login script, no rules. What
 * reaches the arbiter is then what the module under test decided, and a new
 * default-on automation is kept out of every test that builds on this in one
 * place.
 */
const quiet: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
  onEnterRealm: [],
  rules: []
};

describe('the raw byte record', () => {
  /*
   * The tap the capture is built on, and it went unwired for four phases: the
   * `bytes` event existed on `TelnetClient`, `SessionCapture.bytes()` existed
   * and was documented in that file's header, and nothing connected them. The
   * cost was not theoretical — the first disagreement about what the server
   * actually sent, and in what order, had no file to settle it from.
   */
  it('publishes payload bytes undecoded, so an encoding fault survives them', async () => {
    const { sink, raw } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    // Shade and block glyphs: invalid UTF-8, wrong in Latin-1, and exactly what
    // this server opens with. Decoded text could not prove they arrived.
    socket.write(Buffer.from([0xb0, 0xdb, 0xdb, 0xb1]));
    await until(() => raw.length > 0);
    expect(Buffer.concat(raw)).toEqual(Buffer.from([0xb0, 0xdb, 0xdb, 0xb1]));
  });

  it('strips Telnet framing from what it publishes, keeping the payload', async () => {
    const { sink, raw } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    // IAC WILL ECHO around a payload: negotiation is not payload, and a record
    // that mixed the two could not be replayed through the parser.
    socket.write(Buffer.from([0xff, 0xfb, 0x01, 0x41, 0x42]));
    await until(() => Buffer.concat(raw).length >= 2);
    expect(Buffer.concat(raw)).toEqual(Buffer.from([0x41, 0x42]));
  });
});

describe('SessionManager line framing', () => {
  it('frames server output into lines', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('one\r\ntwo\r\n');

    await until(() => lines.length >= 2);
    expect(lines.map((line) => line.plain)).toEqual(['one', 'two']);
    expect(lines.every((line) => line.terminator === 'newline')).toBe(true);
  });

  it('frames the in-place status-line repaint as its own line', async () => {
    // The case that makes this game family different: the server rewrites its
    // status line with ESC[79D ESC[K instead of sending a newline.
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write(`[HP=100/MA=50]:${PROMPT_REPAINT}You are in a room.\r\n`);

    await until(() => lines.length >= 2);
    expect(lines[0]?.plain).toBe('[HP=100/MA=50]:');
    expect(lines[0]?.terminator).toBe('repaint');
    expect(lines[1]?.plain).toBe('You are in a room.');
  });

  it('reassembles a line split across two writes', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('Obvious exits: ');
    await new Promise((resolve) => setTimeout(resolve, 40));
    socket.write('north, south\r\n');

    await until(() => lines.some((line) => line.terminator === 'newline'));
    expect(lines.at(-1)?.plain).toBe('Obvious exits: north, south');
  });

  it('frames a finished prompt the moment it arrives, not after the quiet period', async () => {
    /*
     * The status line carries the vitals and credits the next queued command,
     * and nothing follows a finished `]:` on the wire but this client's own
     * echo (a 50MB GreaterMUD capture, 2026-09-11: 27,166 prompt-ending
     * chunks, every continuation an echo). Waiting out the quiet period read
     * every prompt a median 127ms late and half of them the whole 150ms.
     */
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    const sent = Date.now();
    socket.write(
      `You are in a room.\r\n${PROMPT_REPAINT}\x1b[0;36m[HP=\x1b[1;36m100\x1b[0;36m/MA=\x1b[1;36m50\x1b[0;36m]:`
    );

    await until(() => manager!.character.vitals.hp === 100);
    expect(Date.now() - sent).toBeLessThan(IDLE_FLUSH_MS);
    expect(lines.at(-1)?.plain).toBe('[HP=100/MA=50]:');
    expect(lines.at(-1)?.terminator).toBe('flush');
  });

  it('still waits when something follows the colon, and once the realm puts its state there', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    // The echo glued to the prompt is not a finished prompt: the quiet period
    // frames it, as it always did.
    socket.write('[HP=100/MA=50]:n');
    await new Promise((resolve) => setTimeout(resolve, IDLE_FLUSH_MS / 3));
    expect(lines.filter((line) => line.plain.startsWith('[HP='))).toHaveLength(0);
    await until(() => manager!.character.vitals.hp === 100);
    expect(lines.at(-1)?.plain).toBe('[HP=100/MA=50]:n');

    // A realm that writes its state after the colon: from then on a bare `]:`
    // waits for whatever the realm puts after it.
    socket.write(`${PROMPT_REPAINT}[HP=90/MA=50]: (Resting)`);
    await until(() => manager!.character.vitals.hp === 90);
    socket.write(`${PROMPT_REPAINT}[HP=80/MA=50]:`);
    await new Promise((resolve) => setTimeout(resolve, IDLE_FLUSH_MS / 3));
    expect(manager!.character.vitals.hp).toBe(90);
    await until(() => manager!.character.vitals.hp === 80);
  });

  it('waits for the second half of a prompt the server writes in two pieces', async () => {
    /*
     * The bearfather BBS writes `[HP=40/40,…,S= (Resting)` and then ` ]:` a
     * tenth of a second later — longer than the quiet period a quarter of
     * the time (2026-09-09: 130 of 504 prompts). Flushed between the two, the
     * halves were two lines neither of which was a status line, and every such
     * prompt's vitals and resting state were lost. A prompt that has opened
     * and not closed has not ended, however quiet the socket is.
     */
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('\x1b[0;36m[HP=40/40,MA=7/8,Exp=0,Need=2500,$=0,S= (Resting)');
    await new Promise((resolve) => setTimeout(resolve, IDLE_FLUSH_MS * 1.5));
    expect(lines).toHaveLength(0);
    socket.write(' ]:');

    await until(() => manager!.character.vitals.hp === 40);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.plain).toBe('[HP=40/40,MA=7/8,Exp=0,Need=2500,$=0,S= (Resting) ]:');
    expect(manager.character.vitals.resting).toBe(true);
  });

  it('frames what the realm appends to a finished prompt without waiting the prompt hold', async () => {
    /*
     * The realm writes what it volunteers straight onto the prompt row with no
     * terminator between them — `[HP=127/MA=156]:Broadcast from Mist "dame"`,
     * captures/025 line 313 — so the sentence is only ever framed by the idle
     * flush. Where the prompt itself is one `STATUS_LINE` does not accept —
     * `[hp=` lower-cased, captures/076, 43 times — the buffered text read as a
     * prompt *still arriving*, so it waited `promptHoldMs`; and because the
     * flush is re-armed by every chunk, a realm that kept talking pushed the
     * deadline out again each time. The broadcast reached the Talk card
     * seconds after it was said, or not until the room went quiet.
     *
     * The hold is left long here so that finishing quickly is the assertion:
     * arriving well inside it proves the tail is no longer held for a prompt.
     */
    const { sink, lines } = collect();
    manager = build(sink);
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      session: {
        ...DEFAULT_INTERNAL.tuning.session,
        promptHoldMs: IDLE_FLUSH_MS * 20,
        // Not a prompt either, so it is the sentence hold it must beat.
        sentenceHoldMs: IDLE_FLUSH_MS * 2
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('[hp=127/ma=156]:Broadcast from Mist "dame"');

    // The positive control is the line arriving at all, well inside the hold.
    await until(() => lines.length >= 1, IDLE_FLUSH_MS * 8);
    expect(lines[0]?.plain).toBe('[hp=127/ma=156]:Broadcast from Mist "dame"');
  });

  it('gives up on a prompt the server never finishes', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      session: { ...DEFAULT_INTERNAL.tuning.session, promptHoldMs: IDLE_FLUSH_MS * 2 }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('[HP=4');
    await until(() => lines.length >= 1, IDLE_FLUSH_MS * 4);
    expect(lines[0]?.plain).toBe('[HP=4');
    expect(lines[0]?.terminator).toBe('flush');
  });

  it('waits for the rest of a sentence the wire cut in half', async () => {
    /*
     * bearfather relays a MajorMUD door over the internet and paused 178ms in
     * the middle of a room name (2026-09-17, `Intersection of River St. &
     * Mystic Alle` then `y`). The quiet period framed the half as a line, the
     * room-name rule accepted it, `Also here:` was destroyed with it, and the
     * fragment was written into the character's memory as a place that does
     * not exist; the walk then stopped, unable to say where it was. Measured
     * over 670 sessions, 25 server sentences were cut this way — room exits, a
     * monster's arrival, `who` rows split mid-name. The quiet period is a
     * prompt's, and this tail is not one.
     */
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('\x1b[1;36mIntersection of River St. & Mystic Alle');
    await new Promise((resolve) => setTimeout(resolve, IDLE_FLUSH_MS * 1.5));
    expect(lines).toHaveLength(0);

    // The positive control the absence above needs: the rest arrives and the
    // whole name is framed once, on its own terminator rather than the clock.
    socket.write('y\r\n');
    await until(() => lines.length >= 1);
    expect(lines[0]?.plain).toBe('Intersection of River St. & Mystic Alley');
    expect(lines[0]?.terminator).toBe('newline');
  });

  it('still releases a prompt at the quiet period, however long a sentence waits', async () => {
    /*
     * The hold is for tails that are not prompts, and login is the reason the
     * flush exists at all: every prompt these realms have asked ends at `:` or
     * `?` — bearfather's `(N)onstop, (Q)uit, or (C)ontinue?` among them. The
     * sentence hold is left long so that answering quickly is the assertion.
     */
    const { sink, lines } = collect();
    manager = build(sink);
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      session: { ...DEFAULT_INTERNAL.tuning.session, sentenceHoldMs: IDLE_FLUSH_MS * 20 }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('(N)onstop, (Q)uit, or (C)ontinue?');
    await until(() => lines.length >= 1, IDLE_FLUSH_MS * 4);
    expect(lines[0]?.plain).toBe('(N)onstop, (Q)uit, or (C)ontinue?');
    expect(lines[0]?.terminator).toBe('flush');
  });

  it('releases a trailing prompt once the server goes quiet', async () => {
    // The login prompt never gets a terminator: the server sends it and waits.
    // Without the idle flush the line the player is staring at is invisible to
    // every consumer until the socket closes.
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('Please enter your username or "new":');

    await until(() => lines.length >= 1);
    expect(lines[0]?.plain).toBe('Please enter your username or "new":');
    expect(lines[0]?.terminator).toBe('flush');
  });

  it('does not re-emit a prompt it has already released', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('Password:');
    await until(() => lines.length >= 1);

    manager.disconnect();
    // One whole flush period after the disconnect: if it had armed another
    // timer, that is when the second copy would arrive.
    await new Promise((resolve) => setTimeout(resolve, IDLE_FLUSH_MS * 2));
    expect(lines.filter((line) => line.plain === 'Password:')).toHaveLength(1);
  });

  it('strips ANSI into `plain` while keeping it in `text`', async () => {
    // Grammar first, colour second: rules match plain text, and the attributes
    // stay available alongside as a confidence signal.
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('\x1b[0;32mObvious exits: \x1b[1;33mnorth\x1b[0m\r\n');

    await until(() => lines.length >= 1);
    expect(lines[0]?.plain).toBe('Obvious exits: north');
    expect(lines[0]?.text).toContain('\x1b[1;33m');
  });

  it('numbers lines monotonically and restarts them per connection', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('a\r\nb\r\n');
    await until(() => lines.length >= 2);
    expect(lines.map((line) => line.seq)).toEqual([1, 2]);

    expect(manager.lines).toHaveLength(2);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    expect(manager.lines).toHaveLength(0);
  });

  it('does not let a partial line leak between connections', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('half a line');
    await until(() => lines.length >= 1);
    lines.length = 0;

    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const second = await client(1);
    second.write(' rest\r\n');

    await until(() => lines.length >= 1);
    expect(lines[0]?.plain).toBe(' rest');
  });

  it('keeps the retained line log bounded', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write(Array.from({ length: 700 }, (_, i) => `line ${i}\r\n`).join(''));

    await until(() => manager!.lines.length === 500);
    expect(manager.lines).toHaveLength(500);
    // Oldest dropped, newest kept.
    expect(manager.lines.at(-1)?.plain).toBe('line 699');
  });
});

describe('SessionManager lifecycle', () => {
  it('publishes nothing after dispose', async () => {
    // A pending prompt must not be flushed into a sink whose owner has gone
    // away — that is how a torn-down window gets written to.
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('a prompt with no newline');

    manager.dispose();
    const seen = lines.length;
    // The pending prompt would be released by the idle flush, so the wait is
    // one whole flush period rather than a number chosen to feel safe.
    await new Promise((resolve) => setTimeout(resolve, IDLE_FLUSH_MS * 2));
    expect(lines).toHaveLength(seen);

    manager = null;
  });

  /*
   * A module that owns a clock and is left off the dispose list keeps it
   * running for the life of the process, and the clock pins the whole session
   * in memory: `Events` did, from the day it was written until todo 702.
   * Spied rather than faked, because fake timers would fight the real socket
   * the rest of this file drives.
   */
  it('leaves no clock running after dispose', () => {
    const real = { setTimeout, setInterval, clearTimeout, clearInterval };
    const live = new Set<NodeJS.Timeout>();
    const spies = [
      vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
        const handle = real.setInterval(fn, ms);
        live.add(handle);
        return handle;
      }) as typeof setInterval),
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
        const handle: NodeJS.Timeout = real.setTimeout(() => {
          live.delete(handle);
          fn();
        }, ms);
        live.add(handle);
        return handle;
      }) as typeof setTimeout),
      vi.spyOn(globalThis, 'clearInterval').mockImplementation((handle) => {
        live.delete(handle as NodeJS.Timeout);
        real.clearInterval(handle);
      }),
      vi.spyOn(globalThis, 'clearTimeout').mockImplementation((handle) => {
        live.delete(handle as NodeJS.Timeout);
        real.clearTimeout(handle);
      })
    ];
    try {
      const { sink } = collect();
      const automation: AutomationConfig = {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        events: [{ name: 'check in', command: 'st', everySeconds: 60 }]
      };
      const session = build(sink, { automation });
      const before = new Set(live);
      session.configure(automation, DEFAULT_CONFIG.connection.login);
      // The positive control: the event's clock is armed and pending.
      expect([...live].filter((handle) => !before.has(handle))).not.toHaveLength(0);

      session.dispose();
      expect(live.size).toBe(0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

/*
 * Which closes are a *loss*, which is the whole safety property auto-reconnect
 * rests on. Every deliberate close arrives at the same `close` event, and this
 * is the only place that can tell them apart — so a mistake here is a client
 * that either abandons a character mid-dungeon or dials somebody back into a
 * realm they walked out of, with their password.
 */
describe('telling a lost socket from one that was closed', () => {
  it('reports the far end hanging up, with no reason to stand down', async () => {
    const { sink, drops } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.destroy();
    await until(() => drops.length > 0);
    expect(drops).toEqual([null]);
  });

  it('reports nothing at all when this client asked for the disconnect', async () => {
    const { sink, drops } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await client();

    manager.disconnect();
    await until(() => manager!.state.phase === 'closed');
    expect(drops).toEqual([]);
  });

  /*
   * The player typed their way out and the BBS then hung up on them. At the
   * socket layer that is identical to a dead link; one line above it, it is
   * the one close that must never be dialled back — automatic login would put
   * them straight back in the realm they just left.
   */
  it('carries the reason when the player had left the realm on purpose', async () => {
    const { sink, drops } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    // MajorMUD's completed exit, as bearfather writes it (2026-09-17).
    socket.write('You will exit after a period of silent meditation.\r\n');
    socket.write(
      'Your character has been saved. If you have any comments or suggestions, please\r\n'
    );
    // The block has to be classified before the socket goes, or the latch this
    // reads has not been set — which is the ordering the real stream has too.
    await until(() => manager!.lines.some((line) => /has been saved/.test(line.plain)));
    socket.destroy();

    await until(() => drops.length > 0);
    expect(drops).toEqual(['left-realm']);
  });

  /*
   * The request is not the leaving: the realm refuses exits and interrupts
   * them. A link lost before one completes is a loss, and is dialled back.
   */
  it('carries no reason for an exit the realm never completed', async () => {
    const { sink, drops } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('You will exit after a period of silent meditation.\r\n');
    await until(() => manager!.lines.some((line) => /silent meditation/.test(line.plain)));
    socket.destroy();

    await until(() => drops.length > 0);
    expect(drops).toEqual([null]);
  });

  it('carries the reason when the realm refused the login', async () => {
    const { sink, drops } = collect();
    manager = build(sink, {
      login: {
        enabled: true,
        learn: false,
        username: 'vaelor',
        password: 'wrong',
        steps: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('Invalid username/password!\r\n');
    await until(() => manager!.lines.some((line) => /Invalid username/.test(line.plain)));
    socket.destroy();

    await until(() => drops.length > 0);
    expect(drops).toEqual(['login-refused']);
  });
});

describe('answering the login', () => {
  /**
   * The sequence, and what the server says next once each answer arrives.
   * Every prompt is sent *unterminated*: the server says its piece and waits,
   * which is why the idle flush has to release it before anything can answer.
   */
  const EXCHANGE: Array<{ prompt: string; expect: string }> = [
    { prompt: 'Please enter your username or "new": ', expect: 'vaelor' },
    { prompt: 'Please enter your password: ', expect: 'secret' },
    { prompt: 'Please enter your selection: ', expect: 'P' },
    { prompt: 'Please select a realm: ', expect: '1' },
    { prompt: '[PARADIGM]: ', expect: 'E' }
  ];

  it('answers every prompt without waiting out the acknowledgement timeout', async () => {
    /*
     * The regression this exists for: a login produces no status line, so when
     * only the status line released queue credit, the third answer sat until
     * `ackTimeoutMs` expired and logging in took four and a half seconds. A
     * prompt *is* the acknowledgement — the server has finished with the last
     * command and is waiting — so the window must reopen on one.
     *
     * A window of 2 against a 5s timeout makes the difference unmissable: with
     * prompts acking, the whole exchange finishes in well under a second; with
     * only status lines acking, it could not finish inside this test's budget.
     */
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        pacing: { window: 2, minGapMs: 50, ackTimeoutMs: 5000 }
      },
      login: {
        enabled: true,
        learn: false,
        username: 'vaelor',
        password: 'secret',
        steps: [
          // The account is two rows of the script like any other now: every
          // BBS asks for it and every BBS words the question differently.
          { when: 'Please enter your username', send: '{user}' },
          { when: 'Please enter your password', send: '{password}' },
          { when: 'Please enter your selection', send: 'P' },
          { when: 'Please select a realm', send: '1' },
          { when: 'Please select a character', send: '1' },
          { when: '[PARADIGM]', send: 'E' }
        ]
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    const received: string[] = [];
    socket.on('data', (chunk) => {
      for (const answer of chunk.toString('latin1').split('\r\n')) {
        if (answer.length > 0) received.push(answer);
      }
    });

    const started = Date.now();
    for (const [index, step] of EXCHANGE.entries()) {
      socket.write(step.prompt);
      await until(() => received.length > index, 4000);
    }

    expect(received).toEqual(EXCHANGE.map((step) => step.expect));
    // Generous, but far below even one ackTimeoutMs: the point is that nothing
    // in the sequence blocked on the timeout.
    expect(Date.now() - started).toBeLessThan(3000);
  });

  /*
   * Omniverse's Major BBS (Yang, 2026-11-11): none of these prompts is a type
   * the classifier knows, so only their ending in quiet says they are
   * prompts. Read as typed prompts alone, the username, password and pager
   * `Q` filled a window of 3 and the menu's `m` waited out the timeout, by
   * which time logon notices had redrawn the menu under it.
   */
  it('answers a BBS prompt the classifier does not type without waiting out the timeout', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        pacing: { window: 3, minGapMs: 50, ackTimeoutMs: 5000 }
      },
      login: {
        enabled: true,
        learn: false,
        username: 'yang',
        password: 'secret',
        steps: [
          { when: 'Otherwise type "new"', send: '{user}' },
          { when: 'Enter your password', send: '{password}' },
          { when: '(N)onstop, (Q)uit, or (C)ontinue?', send: 'Q', repeat: true },
          { when: 'Please make your selection', send: 'm' }
        ]
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: string[] = [];
    socket.on('data', (chunk) => {
      for (const answer of chunk.toString('latin1').split('\r\n')) {
        if (answer.length > 0) received.push(answer);
      }
    });
    const prompts = [
      'Otherwise type "new": ',
      'Enter your password:',
      '(N)onstop, (Q)uit, or (C)ontinue?',
      'Please make your selection: '
    ];
    const started = Date.now();
    for (const [index, prompt] of prompts.entries()) {
      socket.write(prompt);
      await until(() => received.length > index, 6000);
    }
    expect(received).toEqual(['yang', 'secret', 'Q', 'm']);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

/*
 * The realm names its own data at its menu — `[MAJORMUD]:`, `[PARADIGM]:` —
 * and that word chooses which of the two bundled worlds the next session
 * walks (`shared/worlds.ts`). This session's world was bound before anything
 * was dialled, so the word is told to the sink to be remembered and, when it
 * disagrees with what is loaded, said once.
 */
describe("the realm's own word for its data", () => {
  /** A one-room stand-in for a bundled world, named as `build-world.mjs` names it. */
  function bundled(world: 'majormud' | 'paradigm'): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 27, source: world, world, rooms: 1, generatedAt: 'x' }),
          JSON.stringify({ m: 1, r: 1, n: 'Town Square', x: {} })
        ].join('\n') + '\n'
      )
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  it('tells the sink once, and says when this session is walking the other world', async () => {
    const { sink, notices } = collect();
    const told: string[] = [];
    manager = build(
      { ...sink, realmTold: (realm) => told.push(realm) },
      { world: bundled('paradigm') }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();

    // Unterminated, as the real prompt is; the idle flush releases it.
    socket.write('[MAJORMUD]: ');
    await until(() => told.length > 0);
    expect(told).toEqual(['majormud']);
    const disagrees = t('session.realm.worldDisagrees', {
      realm: SHIPPED_WORLD_LABEL.majormud,
      world: SHIPPED_WORLD_LABEL.paradigm
    });
    await until(() => notices.includes(disagrees));
    expect(notices.filter((notice) => notice === disagrees)).toHaveLength(1);

    // The prompt arrives on every line at the menu; the word is told once.
    socket.write('[MAJORMUD]: ');
    await new Promise((resolve) => setTimeout(resolve, ABANDON_MS + 50));
    expect(told).toEqual(['majormud']);
  });

  it('says nothing when the realm and the loaded world agree', async () => {
    const { sink, notices } = collect();
    const told: string[] = [];
    manager = build(
      { ...sink, realmTold: (realm) => told.push(realm) },
      { world: bundled('paradigm') }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();

    socket.write('[PARADIGM]: ');
    await until(() => told.length > 0);
    expect(told).toEqual(['paradigm']);
    expect(notices.some(composes('session.realm.worldDisagrees'))).toBe(false);
  });

  it("says nothing about a player's own database, which names no bundled world", async () => {
    const { sink, notices } = collect();
    const told: string[] = [];
    manager = build({ ...sink, realmTold: (realm) => told.push(realm) }, { world: haven() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();

    socket.write('[MAJORMUD]: ');
    await until(() => told.length > 0);
    expect(notices.some(composes('session.realm.worldDisagrees'))).toBe(false);
  });
});

describe("the shadow of the server's input line", () => {
  /*
   * The buffer that decides whether automation may send has to hold what the
   * *server* holds, and a control byte is not text. Measured in
   * `logs/2026-08-30_20-57-36_main.mudcap.jsonl`: twenty Escapes and an Enter
   * were answered with a bare room reprint, exactly as an empty line is.
   */
  it('keeps what the server would keep', () => {
    expect(editorInput('north')).toBe('north');
    expect(editorInput('n\r')).toBe('n\r');
    // The erases are modelled by the caller, so they survive this.
    expect(editorInput('no\x7f')).toBe('no\x7f');
  });

  it('keeps nothing of the keys the server keeps nothing of', () => {
    // Escape, on its own and twenty times over.
    expect(editorInput('\x1b')).toBe('');
    expect(editorInput('\x1b'.repeat(20) + '\r')).toBe('\r');
    // An arrow key, which is where dropping only the introducer would leave
    // `[A` behind and hold automation just as thoroughly.
    expect(editorInput('\x1b[A')).toBe('');
    expect(editorInput('\x1b[1;5C')).toBe('');
    // A function key (SS3), Tab, and a Ctrl chord.
    expect(editorInput('\x1bOP')).toBe('');
    expect(editorInput('\t')).toBe('');
    expect(editorInput('\x01')).toBe('');
  });

  /* A sequence the chunk ends inside is consumed whole rather than leaving
     half of something the server is not holding at all. */
  it('consumes a sequence the chunk ends inside', () => {
    expect(editorInput('n\x1b[')).toBe('n');
    expect(editorInput('n\x1b')).toBe('n');
  });
});

describe('a person at the keyboard', () => {
  /*
   * Typing is a state, not an event, and it begins at the first keystroke.
   *
   * The grace used to be started only where a *committed* command is handled —
   * inside the newline loop — so automation stood down for the moment after
   * somebody finished typing and competed with them for every moment before
   * it. `pu small lashworm` is a second and a half of keystrokes, and a
   * command the client interleaves into that is what turns it into
   * `lpu small lashworm`, which this server answers by saying out loud in the
   * room.
   */
  it('stands automation down from the first keystroke, not from the Enter', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();

    // One keystroke, no terminator: nothing is committed and nothing can be.
    manager.send('p');

    // The entry probe fires on reaching the realm, so there is something real
    // wanting to send. It must not, while a half-typed word is on the line.
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    /*
     * Both halves of the situation, rather than a sleep long enough that one
     * would surely have happened: the probe really did queue something, and
     * the queue really is standing down. A sleep asserted neither, so a probe
     * that had stopped firing at all passed this as though the hold worked.
     */
    await until(() => manager!.automation.queue.depth > 0 && manager!.automation.queue.suppressed);
    await new Promise((resolve) => setTimeout(resolve, 25));
    // The keystroke itself reaches the socket -- it is the player's -- so what
    // is asserted is that no *command* was committed behind it.
    expect(Buffer.concat(chunks).toString('latin1')).toBe('p');
  });

  /*
   * The other half of the hold, and it is about *byte order on the wire*.
   *
   * `noteTyping(false)` releases held commands synchronously, and when it ran
   * before the Enter keystroke had been written to the socket, the released
   * command overtook the very terminator that released it: the server read
   * `dance` + `pu thin carrion beast` as one line and said
   * `dancepu thin carrion beast` out loud in the room. Captured live,
   * 2026-08-26, 14:22 session.
   */
  it('puts the Enter on the wire before the command it releases', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();

    // In the realm, so the entry probe queues real commands...
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    // ...while a half-typed word holds them.
    for (const key of 'dance') manager.send(key);
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.automation.queue.depth > 0 && manager!.automation.queue.suppressed);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(Buffer.concat(chunks).toString('latin1')).toBe('dance');

    // Enter. Everything held may now go — behind the terminator, never past it.
    manager.send('\r');
    await until(() => Buffer.concat(chunks).toString('latin1').includes('\r\n'));
    const wire = Buffer.concat(chunks).toString('latin1');
    expect(wire.startsWith('dance\r')).toBe(true);
    // The released command begins only after the player's terminator.
    const released = wire.slice('dance\r'.length);
    expect(released.length).toBeGreaterThan(0);
    expect(released.startsWith('\r')).toBe(false);
  });

  /*
   * And the failure that made `editorInput` necessary, end to end.
   *
   * Escape leaves no character in the server's line, so it is not a half-typed
   * command and must not stand automation down. It did: every keystroke went
   * into the shadow buffer, `outbound` never emptied, and the hold ran to its
   * twenty-second ceiling — re-armed by each further key. A hostile walked
   * into a room, the attack was decided in the same millisecond and sat in the
   * queue for twenty-two seconds while the monster hit the character sixteen
   * times (`logs/2026-08-30_20-57-36_main.mudcap.jsonl`, t=43603 to t=66056).
   *
   * The positive control is the assertion itself: what is checked is that a
   * real command *arrived*, not that a sleep passed without one.
   */
  it('is not held down by keys the server keeps no text of', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();

    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    // Escape, then an arrow key: two keystrokes and no line.
    manager.send('\x1b');
    manager.send('\x1b[A');
    // In the realm, so the entry probe has something real it wants to send.
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);

    await until(() => Buffer.concat(chunks).toString('latin1').includes('rm\r\n'));
    expect(manager.automation.queue.suppressed).toBe(false);
  });

  /*
   * The stat screen, which is not a half-typed line and not a menu.
   *
   * `train stats` is answered with `Player.Exits()` and a telnet field form,
   * and with **no prompt** — so the acknowledgement window the queue paces on
   * never closes, `reclaimStalled` hands the credit back, and everything
   * automation proposes is typed into whichever field has focus. The first one
   * is the character's family name: the report this is from is a character
   * called `Festus CPREV`.
   */
  it('stands automation down for the stat screen and picks it back up at a prompt', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();

    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    /*
     * The positive control on the way in, in both halves: the entry probe has
     * really sent, and it still has more queued behind the pacing gap. So an
     * absence below is this hold, and not a client that had gone quiet.
     */
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(
      () =>
        Buffer.concat(chunks).toString('latin1').includes('rm\r\n') &&
        manager!.automation.queue.depth > 0
    );

    const before = Buffer.concat(chunks).toString('latin1');
    manager.send('train stats\r');
    expect(manager.automation.queue.suppressed).toBe(true);
    // Emptied, not paused: what was queued was decided for a character who was
    // standing in a room, and the server has already taken them out of it.
    expect(manager.automation.queue.depth).toBe(0);

    // The client has had its chance: the rest of the entry probe was due
    // several times over inside this.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(Buffer.concat(chunks).toString('latin1')).toBe(before + 'train stats\r\n');

    // Back at a prompt after the ask's echo: here the realm refusing it.
    socket.write('train stats\r\nYour command had no effect.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => !manager!.automation.queue.suppressed);
  });

  /*
   * Todo 02b, from `2026-10-03_17-51-16_soul.mudcap.jsonl`: `train` then
   * `train stats` went out together, and the prompts the server printed before
   * it reached `train stats` (the room's repaint, then the one closing the
   * level's answer) each released the hold. The `st` and `exp` the level asked
   * for were then typed into the screen, and `st` replaced the family name.
   * Only a prompt after the `train stats` echo is the command line coming back.
   */
  it('keeps automation stood down from train stats until the screen it opened is left', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const seen = (): string => Buffer.concat(chunks).toString('latin1');
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    // The positive control: the entry probe is really sending, more queued.
    await until(() => seen().includes('rm\r\n') && manager!.automation.queue.depth > 0);

    manager.send('train\r');
    manager.send('train stats\r');
    expect(manager.automation.queue.suppressed).toBe(true);
    await until(() => seen().endsWith('train\r\ntrain stats\r\n'));
    const before = seen();
    const capture = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'fixtures/paradigm-train-then-stat-screen.json'), 'utf8')
    ) as { chunks: Array<{ s: string }> };
    for (const { s } of capture.chunks) socket.write(iconv.encode(s, 'cp437'));

    // Every chunk was read: the screen itself has been framed.
    await until(() => lines.some((line) => line.text.includes('Point Cost Chart')));
    expect(manager.automation.queue.suppressed).toBe(true);
    expect(seen()).toBe(before);

    // Leaving the screen (`SAVE`) gives the command line back.
    socket.write(
      '\x1b[23;1HTo prevent accidental suicide or reroll, these commands\r\n' +
        'have been password protected.\r\n[HP=74/KAI=9]:'
    );
    await until(() => !manager!.automation.queue.suppressed);
  });

  /*
   * Todo 115: `SAVE` prints the suicide-password paragraph and the room
   * **before** the prompt, and the sheet refresh that sentence triggers went to
   * a queue still held and was dropped — the client kept the old figures for
   * the session. The exit sentence is a release too.
   */
  it('lets the sheet be asked for again the moment the form has saved', async () => {
    const { sink } = collect();
    // The entry probe (`rm st i exp …`) is the shipped `onEnterRealm`, kept.
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const seen = (): string => Buffer.concat(chunks).toString('latin1');
    const asks = (): number => seen().split('st\r\n').length - 1;
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    // The positive control: the entry probe is really sending.
    await until(() => seen().includes('rm\r\n'), 5000);

    // The hold empties whatever the entry probe still had queued, so a later
    // `st` is unmistakably the refresh.
    manager.send('train stats\r');
    expect(manager.automation.queue.suppressed).toBe(true);
    expect(manager.automation.queue.depth).toBe(0);
    const before = asks();
    socket.write(
      'To prevent accidental suicide or reroll, these commands\r\n' +
        'have been password protected. You have not yet entered\r\n' +
        'your suicide password, so please do so soon using the\r\n' +
        'SET SUICIDE command.\r\n'
    );
    await until(() => !manager!.automation.queue.suppressed);
    // Behind the entry probe's unanswered commands the window is full; the
    // stall reclaim (`ackTimeoutMs`) is what lets the refresh out here.
    await until(() => asks() > before, 8000);
  }, 15_000);
});

describe('the decision trace', () => {
  /** Drives the fixture to the realm, which is what makes the probe fire. */
  async function reachTheRealm(socket: net.Socket): Promise<void> {
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
  }

  it('records what the arbiter sent, and why', async () => {
    // A rule firing is not a command sent -- an intent can be coalesced away,
    // expire, or be cancelled in between -- so the send is recorded separately.
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    await reachTheRealm(socket);

    await until(() => manager!.automation.sent.length > 0);
    const trace = manager!.automation;
    expect(trace.enabled).toBe(true);
    expect(trace.sent[0]?.reason).toBe(t('automation.routines.reasonEnterRealm'));
    expect(DEFAULT_CONFIG.automation.onEnterRealm).toContain(trace.sent[0]?.command);
  });

  it('reads newest first, because a trace is read backwards', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    await reachTheRealm(socket);

    await until(() => manager!.automation.sent.length >= 2);
    const sent = manager!.automation.sent;
    expect(sent[0]!.at).toBeGreaterThanOrEqual(sent[1]!.at);
  });

  it('publishes the first change immediately rather than after the interval', async () => {
    // A trace you have to wait a beat for is a worse trace.
    const { sink, traces } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    await reachTheRealm(socket);

    await until(() => traces.length > 0);
    expect(traces.length).toBeGreaterThan(0);
  });

  it('forgets the trace on a new connection', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    await reachTheRealm(socket);
    await until(() => manager!.automation.sent.length > 0);

    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    expect(manager.automation.sent).toEqual([]);
  });
});

describe('credentials in the record', () => {
  /**
   * The session capture records every outbound command verbatim, which is what
   * makes it useful for pattern work and exactly why the answer to a password
   * prompt must be filtered before it gets there.
   */
  function withCommands(): { sink: SessionSink; commands: string[] } {
    const commands: string[] = [];
    const { sink } = collect();
    return { commands, sink: { ...sink, command: (command) => commands.push(command) } };
  }

  it('never writes down the answer to a password prompt', async () => {
    const { sink, commands } = withCommands();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('Please enter your password:\r\n');
    await until(() => manager!.character.phase !== 'unknown' || true);
    // Whoever answers -- automator or a person typing -- it is the prompt that
    // makes the next command a secret, not who sent it.
    await new Promise((r) => setTimeout(r, 50));
    manager.send('hunter2\r');

    await until(() => commands.length > 0);
    expect(commands).not.toContain('hunter2');
    expect(commands[0]).toMatch(/^•+$/);
  });

  it('redacts one command, not every command after it', async () => {
    const { sink, commands } = withCommands();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('Please enter your password:\r\n');
    await new Promise((r) => setTimeout(r, 50));
    manager.send('hunter2\r');
    manager.send('look\r');

    await until(() => commands.length >= 2);
    expect(commands[1]).toBe('look');
  });

  it('redacts the password the automator sends, not the command after it', async () => {
    /*
     * The bug this exists for, found by reading a real capture: the flag was
     * armed *after* the login automator saw the block, and the automator
     * answers synchronously from inside that call. So the password went into
     * the file verbatim and the menu selection after it was starred out --
     * which looks entirely correct until you read the file.
     */
    const commands: string[] = [];
    const { sink } = collect();
    manager = build(
      { ...sink, command: (command) => commands.push(command) },
      {
        automation: {
          ...DEFAULT_CONFIG.automation,
          pacing: { window: 2, minGapMs: 10, ackTimeoutMs: 5000 }
        },
        login: {
          enabled: true,
          learn: false,
          username: 'vaelor',
          password: 'secret',
          steps: [
            // The account is two rows of the script like any other now: every
            // BBS asks for it and every BBS words the question differently.
            { when: 'Please enter your username', send: '{user}' },
            { when: 'Please enter your password', send: '{password}' },
            { when: 'Please enter your selection', send: 'P' },
            { when: 'Please select a realm', send: '1' },
            { when: 'Please select a character', send: '1' },
            { when: '[PARADIGM]', send: 'E' }
          ]
        }
      }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('Please enter your username or "new": ');
    await until(() => commands.length >= 1, 4000);
    socket.write('Please enter your password: ');
    await until(() => commands.length >= 2, 4000);
    socket.write('Please enter your selection: ');
    await until(() => commands.length >= 3, 4000);

    expect(commands[0]).toBe('vaelor');
    expect(commands[1]).toMatch(/^•+$/);
    expect(commands[2]).toBe('P');
    expect(commands.join(' ')).not.toContain('secret');
  });

  it('redacts the configured password at a prompt the classifier did not read', async () => {
    /*
     * The prompt is the primary key, and it is also the weak point: a BBS
     * front-end the classifier has never met produces no `prompt-password`
     * block, so a manual login there would have written the password down
     * verbatim. The configured credential is the one thing known without
     * reading the prompt -- and only an exact match counts, so the command
     * after it is recorded as itself.
     */
    const commands: string[] = [];
    const { sink } = collect();
    manager = build(
      { ...sink, command: (command) => commands.push(command) },
      { login: { ...DEFAULT_CONFIG.connection.login, username: 'vaelor', password: 'hunter2' } }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    // Not a shape the classifier knows, so nothing arms the prompt-keyed redaction.
    socket.write('Secret word? ');
    await new Promise((r) => setTimeout(r, 50));
    manager.send('hunter2\r');
    manager.send('look\r');

    await until(() => commands.length >= 2);
    expect(commands[0]).toMatch(/^•+$/);
    expect(commands[1]).toBe('look');
    expect(commands.join(' ')).not.toContain('hunter2');
  });

  /*
   * The case neither of the other two arms reaches.
   *
   * An unrecognised BBS asks for both on one line, so the script answers with
   * `login {user} {password}`: the classifier types nothing, and the command is
   * not *equal* to the configured password. `Intent.secret` is the third arm,
   * set where the automator fills the placeholder in and carried on the intent
   * so the queue holding it cannot spend the mask on somebody else's line.
   */
  it('redacts a filled template at a prompt the classifier did not read', async () => {
    const commands: string[] = [];
    const { sink } = collect();
    manager = build(
      { ...sink, command: (command) => commands.push(command) },
      {
        login: {
          ...DEFAULT_CONFIG.connection.login,
          enabled: true,
          username: 'vaelor',
          password: 'hunter2',
          steps: [{ when: 'Account', send: 'login {user} {password}' }]
        }
      }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    // No newline: the idle flush releases it, which is what makes it a prompt.
    socket.write('Account: ');
    await until(() => commands.length >= 1, 4000);

    expect(commands[0]).toMatch(/^•+$/);
    expect(commands.join(' ')).not.toContain('hunter2');
    // The username is not a secret, but it went out inside the same command,
    // so the whole line is masked rather than half of it.
    expect(commands.join(' ')).not.toContain('vaelor');
  });

  it('redacts the answers to the account-creation password prompts too', async () => {
    /*
     * Found by the corrected `check:secrets`: a 2026-08-26 capture held a
     * password twice, typed at `Please enter the password you would like to
     * use:` and again at `Please confirm your new password:`, two days after
     * the login prompt was keyed on. The answer here is deliberately *not* a
     * configured password, so this proves the prompt path and not the match.
     */
    const { sink, commands } = withCommands();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('Please enter the password you would like to use:\r\n');
    await new Promise((r) => setTimeout(r, 50));
    manager.send('brandnew1\r');
    socket.write('Please confirm your new password:\r\n');
    await new Promise((r) => setTimeout(r, 50));
    manager.send('brandnew1\r');
    manager.send('look\r');

    await until(() => commands.length >= 3);
    expect(commands[0]).toMatch(/^•+$/);
    expect(commands[1]).toMatch(/^•+$/);
    expect(commands[2]).toBe('look');
    expect(commands.join(' ')).not.toContain('brandnew1');
  });

  it('leaves ordinary commands alone', async () => {
    const { sink, commands } = withCommands();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    await client();
    manager.send('who\r');
    await until(() => commands.length > 0);
    expect(commands[0]).toBe('who');
  });
});

describe('losing the connection', () => {
  it('stops a walk rather than reporting progress nothing is making', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    // A route that has already started; the room it expects never arrives
    // because the socket goes away underneath it.
    const started = manager.walker.start(
      {
        cost: 1,
        blocked: false,
        steps: [
          {
            from: '1/1',
            to: '1/2',
            direction: 'e',
            command: 'e',
            name: 'Next',
            requirement: null,
            dark: false
          }
        ]
      },
      { ...manager.character, room: { ...manager.character.room, map: 1, number: 1 } }
    );
    expect(started).toBeNull();
    expect(manager.walker.progress.status).toBe('walking');

    socket.destroy();
    await until(() => manager!.walker.progress.status === 'stopped');
    expect(manager.walker.progress.reason).toBe(t('session.walk.stoppedConnectionClosed'));
  });
});

/*
 * The panic button, and why it mostly refuses.
 *
 * "Disconnect when health is low" is what every MegaMUD-era client offers, and
 * on this server family an unclean disconnect costs a percentage of *maximum*
 * HP — fatal at exactly the health that makes somebody want it. So the feature
 * exists and the interesting behaviour is the refusal.
 */
describe('hanging up to escape', () => {
  const safety = (
    over: Partial<(typeof DEFAULT_CONFIG)['automation']['safety']['hangUp']> = {}
  ) => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    // Nobody at the keyboard: low health waits for a player who is (todo 79).
    afk: { ...DEFAULT_CONFIG.automation.afk, afterMinutes: 0 },
    onEnterRealm: [],
    rules: [],
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      hangUp: {
        ...DEFAULT_CONFIG.automation.safety.hangUp,
        enabled: true,
        belowHealth: 0.3,
        // The charged realm, which is where the refusals below live.
        penalties: true,
        onPlayerInRoom: false,
        ...over
      }
    }
  });

  /*
   * A maximum, then a status line low enough to trip it.
   *
   * `health` is the one command that reports current and maximum together, so
   * it is the cheapest way to give the tracker a maximum — and without one the
   * fraction is unknown and nothing may fire, which is itself a case below.
   */
  const knowMaximum = (socket: net.Socket): void => {
    socket.write('Health: 100/100 [100%]\r\n');
  };
  /*
   * Something standing here that low health is a reason to hang up on (todo
   * 01). A capitalised name nothing places: the realm data cannot make it a
   * monster it would refuse over, and it is not a player.
   */
  const strangerHere = async (socket: net.Socket): Promise<void> => {
    socket.write('Rat Cellar\r\nAlso here: Gorgo.\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.occupants.length > 0);
  };
  const hurt = async (socket: net.Socket): Promise<void> => {
    await strangerHere(socket);
    knowMaximum(socket);
    socket.write('[HP=100]:\r\n');
    // The fall has to arrive as a *change*, so the healthy line lands first.
    await until(() => manager!.character.vitals.hp === 100);
    socket.write('[HP=10]:\r\n');
  };
  // Every hangup the client chooses says the character stays off, whatever it says first.
  const hangingUp = composes('session.safety.hangUpStaysOff');
  const staysOff = (notice: string): string => t('session.safety.hangUpStaysOff', { notice });
  const notHangingUp = composes([
    'session.safety.hangUpRefused',
    'session.safety.hangUpSwitchedOff'
  ]);
  // Only PvP charges a hangup (todo 131): Vaelor, a player on the roster, opens on the character.
  const playerAttacks = async (socket: net.Socket): Promise<void> => {
    socket.write('Vaelor just entered the Realm.\r\n');
    await until(() => manager!.character.online.some((who) => who.name === 'Vaelor'));
    socket.write('Vaelor moves to attack you!\r\n');
    await until(() => manager!.character.combat.attackers.length > 0);
  };
  const inPvp = (text: string | undefined): boolean =>
    text?.includes(t('automation.hangUp.reasonPvpNamed', { name: 'Vaelor', minutes: 5 })) === true;

  it('hangs up when health falls and nothing says it would be penalised', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await hurt(await client());

    await until(() => notices.some(hangingUp));
    await until(() => manager?.state.phase === 'closing' || manager?.state.phase === 'closed');
  });

  /* Unknown is not zero: a maximum that has not arrived must never trip this. */
  it('does not hang up on a health figure with no maximum behind it', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=10]:\r\n');

    await settled(10);
    expect(notices.some(hangingUp)).toBe(false);
    expect(manager?.state.phase).toBe('connected');
  });

  /*
   * The whole point. A hangup in PvP is penalised, and refusing is said out
   * loud — somebody who turned this on is relying on it, and a safety feature
   * that silently declines is worse than one that was never offered.
   */
  it('refuses while a player is fighting it, and says why', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    knowMaximum(socket);
    await playerAttacks(socket);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(notHangingUp));
    const refusal = notices.find(notHangingUp) ?? '';
    expect(inPvp(refusal)).toBe(true);
    // And it stays connected, which is the part that matters.
    expect(manager?.state.phase).toBe('connected');
  });

  /*
   * "Why did the bot run?" has to be answerable from a trace, and hanging up
   * is the one decision with a consequence nothing can undo. A refusal has to
   * be there too: somebody who turned a safety feature on and saw nothing
   * happen needs to see that it *decided* not to.
   */
  it('records the refusal where somebody can read it', async () => {
    const { sink, traces } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    knowMaximum(socket);
    // The attack is what makes the hangup charged, so it lands before the status line.
    await playerAttacks(socket);
    socket.write('[HP=10]:\r\n');

    await until(() => traces.some((trace) => trace.safety.length > 0));
    const decision = traces.at(-1)?.safety[0];
    expect(decision?.action).toBe('hang up');
    expect(decision?.acted).toBe(false);
    expect(inPvp(decision?.refused)).toBe(true);
    expect(decision?.because).toBe(t('session.safety.whyHealth', { percent: '10%' }));
  });

  it('records the hangup itself, which produces no command to record', async () => {
    const { sink, traces } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await hurt(await client());

    await until(() => traces.some((trace) => trace.safety.some((entry) => entry.acted)));
    const decision = traces.at(-1)?.safety.find((entry) => entry.acted);
    expect(decision?.action).toBe('hang up');
  });

  it('says it once rather than on every status line', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    knowMaximum(socket);
    await playerAttacks(socket);
    for (const hp of [12, 11, 10, 9, 8]) {
      socket.write(`[HP=${hp}]:\r\n`);
      await until(() => manager!.character.vitals.hp === hp);
    }
    await until(() => notices.some(notHangingUp));
    expect(notices.filter(notHangingUp)).toHaveLength(1);
  });

  /* A realm that charges nothing: below the floor it hangs up, whatever it can see (todo 01). */
  it('hangs up whatever it can see where the settings say the realm charges nothing', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety({ penalties: false }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    knowMaximum(socket);
    socket.write('The orc rogue slashes you for 5 damage!\r\n');
    /*
     * The blow is what makes the hangup unclean, so it has to land before the
     * status line that would otherwise trip it. `blows` and not `attackers`:
     * a monster's attack text is realm data, so nothing in the line says where
     * the name stops, and with no room block to name the occupants the roster
     * of attackers stays empty. The blow was still counted.
     */
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(hangingUp));
    expect(notices.find(hangingUp)).toBe(
      staysOff(
        t('session.safety.hangingUpUnchargedSetting', {
          why: t('session.safety.whyHealth', { percent: '10%' })
        })
      )
    );
  });

  /*
   * Paradigm's realm menu says what a hang-up costs, and what it said outranks
   * the setting both ways (todo 01): the wire's own menu, then the player's `2`.
   */
  const PARADIGM_MENU = [
    '[1] . Paradigm PVE (v1.9.1) [ PvE ]',
    '    . . Character Limit 2',
    '[2] . Paradigm PVP (v1.9.1) [ PvP Enabled ]',
    '    . . PvP Level Range 12',
    '    . . Hang Penalties 25%',
    '',
    'Please select a realm: '
  ].join('\r\n');
  const chooseRealm = async (socket: net.Socket, choice: string): Promise<void> => {
    socket.write(PARADIGM_MENU);
    await until(() => manager!.character.phase === 'authenticating');
    manager!.send(`${choice}\r`);
  };

  it('refuses on the realm the menu says charges, whatever the setting says', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety({ penalties: false }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await chooseRealm(socket, '2');
    await until(() =>
      notices.includes(t('session.safety.realmCharges', { realm: 'Paradigm PVP', percent: 25 }))
    );
    knowMaximum(socket);
    await playerAttacks(socket);
    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(notHangingUp));
    expect(manager.state.phase).toBe('connected');
  });

  /* `PenalizeHangInMobCombat` is false at `GMUDServer.cs:120`: a monster charges nothing (todo 131). */
  it('hangs up beside a monster on the realm the menu says charges', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await chooseRealm(socket, '2');
    await until(() =>
      notices.includes(t('session.safety.realmCharges', { realm: 'Paradigm PVP', percent: 25 }))
    );
    knowMaximum(socket);
    socket.write('The orc rogue slashes you for 5 damage!\r\n');
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(hangingUp));
    expect(notices.some(notHangingUp)).toBe(false);
  });

  it('hangs up on the realm the menu says charges nothing, whatever the setting says', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety({ penalties: true }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await chooseRealm(socket, '1');
    await until(() =>
      notices.includes(t('session.safety.realmChargesNothing', { realm: 'Paradigm PVE' }))
    );
    knowMaximum(socket);
    socket.write('The orc rogue slashes you for 5 damage!\r\n');
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(hangingUp));
    expect(notices.find(hangingUp)).toBe(
      staysOff(
        t('session.safety.hangingUpUncharged', {
          why: t('session.safety.whyHealth', { percent: '10%' }),
          realm: 'Paradigm PVE'
        })
      )
    );
  });

  /*
   * The condition nothing on screen shows. Combat is over, nothing in the room
   * is swinging, the status line looks like any other — and a hangup is still
   * penalised for five minutes after a player's blow either way. The roster is
   * what makes Vaelor a player rather than a monster's realm-data name.
   */
  it('refuses inside the five-minute PvP window after combat has ended', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    knowMaximum(socket);
    socket.write('Vaelor just entered the Realm.\r\n');
    await until(() => manager!.character.online.some((who) => who.name === 'Vaelor'));
    socket.write('Vaelor moves to attack you!\r\n');
    await until(() => manager!.character.combat.attackers.length > 0);
    socket.write('*Combat Off*\r\n');
    await until(() => !manager!.character.inCombat);
    await strangerHere(socket);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(notHangingUp));
    const refusal = notices.find(notHangingUp) ?? '';
    expect(refusal).toBe(
      t('session.safety.hangUpRefused', {
        why: t('session.safety.whyHealth', { percent: '10%' }),
        reasons: t('automation.hangUp.reasonPvpNamed', { name: 'Vaelor', minutes: 5 })
      })
    );
    expect(manager?.state.phase).toBe('connected');
  });

  it('does nothing at all while it is switched off', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety({ enabled: false }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await hurt(await client());

    await settled(10);
    expect(notices.some((notice) => hangingUp(notice) || notHangingUp(notice))).toBe(false);
    expect(manager?.state.phase).toBe('connected');
  });

  /* The master switch outranks it: with automation off, nothing automated acts. */
  it('does nothing while automation as a whole is off', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: { ...safety(), enabled: false } });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await hurt(await client());

    await settled(10);
    expect(notices.some((notice) => hangingUp(notice) || notHangingUp(notice))).toBe(false);
  });
});

/*
 * Running away is the escape that works: walking out breaks combat and carries
 * none of the penalty an unclean disconnect does, which is exactly why the
 * hangup refusal tells you to do this instead.
 *
 * **What it sends is a direction, and these tests assert the direction.** They
 * used to assert the word `flee`, and passed for four phases while the server
 * answered every one of them `Your command had no effect.` — a test that
 * watches for a token rather than for an effect grades the client on its
 * intentions. Each of these now gives the character a room with exits in it,
 * because a room is where a way out comes from.
 */
describe('running away', () => {
  const escaping = (
    over: Partial<(typeof DEFAULT_CONFIG)['automation']['safety']['retreat']> = {}
  ) => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: [],
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      retreat: {
        ...DEFAULT_CONFIG.automation.safety.retreat,
        enabled: true,
        belowHealth: 0.3,
        whenOutnumbered: 0,
        cooldownMs: 3000,
        ...over
      } as RetreatConfig
    }
  });

  /**
   * Any sentence the escape says when it acts, and the one it says when it
   * cannot. One matcher, so a test asserting *nothing happened* cannot pass
   * because the wording moved to a different rung.
   */
  const RAN = composes([...RUNNING, ...NOT_RUNNING]);

  /** A room with two ways out of it, which is what an escape needs. */
  const ROOM = 'Rat Cellar\r\nObvious exits: north, south\r\n';

  /**
   * Everything the client committed to the wire, polled for the command under
   * test rather than read after a fixed sleep. The queue paces a send behind
   * `minGapMs` and the escape is proposed in the `emergency` band, so a wait
   * sized for the nominal case is a test being impatient rather than the
   * feature being slow — and one sized to never be impatient is 600ms every
   * run.
   */
  const sent = (socket: net.Socket, pattern: RegExp): Promise<string> => {
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');
    return until(() => pattern.test(wire())).then(wire);
  };

  it('runs when health falls, in a fight — and it is a move that goes out', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = sent(socket, /\bn\r\n/);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    // The drop has to arrive as a *change*, so the lines that set the maximum
    // and open the fight have to land first. Waiting for the fight itself
    // proves both did — it is the later of the two.
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(RAN));
    // North, because it is the first exit the room printed and nothing here is
    // placed — the bottom rung of the ladder, which is still an exit.
    expect(await seen).toMatch(/\bn\r\n/);
    expect(composes(RUNNING, { direction: 'n' })(notices.find(RAN) ?? '')).toBe(true);
  });

  /*
   * The room said nothing, and there is nothing behind us on the trail. So
   * nothing is sent — and the point is that it *says so*: a refusal reported
   * as an action is how a word that did nothing survived four phases.
   */
  it('refuses out loud rather than inventing a way out', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes(NOT_RUNNING)));
    /*
     * No move reached the wire — not a direction, and certainly not a word
     * invented for the purpose.
     *
     * Not *nothing*, which is what this asserted first and is a stronger claim
     * than the feature makes: a refused escape leaves nothing in flight, so
     * everything else that keeps a character alive is free to act, and here
     * `Recovery` sits it down. That is the point of the refusal being a
     * refusal — it used to arm the in-flight window and switch resting,
     * healing and fighting all off while printing *standing and fighting*.
     */
    expect(Buffer.concat(chunks).toString('latin1')).not.toMatch(/\b[nsewud]\r\n/);
    // The trace is published on its own throttle, so it is waited for rather
    // than read off whatever had been pushed when the notice landed.
    await until(() => traces.some((trace) => trace.safety.length > 0));
    const decision = traces.at(-1)?.safety[0];
    expect(decision).toMatchObject({ action: 'retreat', acted: false });
    expect(decision?.refused).toBe(t('session.safety.escapeNoExitReason'));
  });

  /* An escape out of combat is a wasted move that puts the character in a room
     it did not choose. */
  it('does not run when nothing is fighting it', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('[HP=10]:\r\n');

    await settled(10);
    expect(notices.some(RAN)).toBe(false);
  });

  it('does not run above the threshold', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=90]:\r\n');

    await settled(90);
    expect(notices.some(RAN)).toBe(false);
  });

  /*
   * Being swarmed at full health. A health threshold notices too late — by the
   * time the bar is low the next round has already been rolled.
   */
  it('runs when outnumbered, whatever the health says', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping({ whenOutnumbered: 2 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    /*
     * The room, which is two facts at once here. It is where the way out comes
     * from — and it is also the only thing that can say a monster's name ends
     * at `rogue`, because there is nothing in `The orc rogue slashes you for 1
     * damage!` that says where the name stops. Either the room or the realm's
     * monster table has to; this session has no realm, so the room does. That
     * is exactly what the client does on a realm it has no data for.
     */
    socket.write('Rat Cellar\r\n');
    socket.write('Also here: orc rogue, cave rat.\r\n');
    socket.write('Obvious exits: north\r\n');
    socket.write('*Combat Engaged*\r\n');
    socket.write('The orc rogue slashes you for 1 damage!\r\n');
    socket.write('The cave rat bites you for 1 damage!\r\n');
    // Both blows, not just the first: the count is what is under test.
    await until(() => manager!.character.combat.attackers.length >= 2);
    socket.write('[HP=98]:\r\n');

    await until(() => notices.some(RAN));
    expect(
      composes(RUNNING, { why: t('session.safety.whyAttackers', { count: 2 }) })(
        notices.find(RAN) ?? ''
      )
    ).toBe(true);
  });

  /* MegaMUD's ManaRun%: a caster with an empty pool is losing whatever the
     health bar says. The prompt states both figures, and the mana one is the
     trigger here — the health stays full throughout. */
  it('runs when mana falls under its floor, whatever the health says', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping({ belowMana: 0.2 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=100/100,MA=5/50]:\r\n');

    await until(() => notices.some(RAN));
    expect(
      composes(RUNNING, { why: t('session.safety.whyMana', { percent: '10%' }) })(
        notices.find(RAN) ?? ''
      )
    ).toBe(true);
  });

  it('does not count one attacker as being outnumbered', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping({ whenOutnumbered: 2 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    socket.write('The orc rogue slashes you for 1 damage!\r\n');
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=98]:\r\n');

    await settled(98);
    expect(notices.some(RAN)).toBe(false);
  });

  /*
   * A status line arrives every few hundred milliseconds under pressure. One
   * queued move, not a queue full of them — coalesced by *intent*, which is the
   * rule the queue exists for. Never by command text: a second `n` is a
   * different move, and a second escape is the same intent.
   */
  it('queues one escape however many status lines arrive', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    for (const hp of [12, 11, 10, 9, 8]) {
      socket.write(`[HP=${hp}]:\r\n`);
      await until(() => manager!.character.vitals.hp === hp);
    }
    await until(() => notices.some(RAN));
    expect(notices.filter(RAN)).toHaveLength(1);
  });

  /* And an escape, which does produce a command, is still recorded as a
     decision: the command says what was sent, and this says why — and, since
     there are four ways to know an exit, which of them answered. */
  it('records why it ran, which way, and how it knew that way', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    // The decision is written on the outcome, not the send (todo 06): the
    // room the move reached is what says the escape acted.
    await until(() => notices.some(RAN));
    socket.write('Rat Warren\r\nObvious exits: south\r\n');

    await until(() => traces.some((trace) => trace.safety.length > 0));
    const decision = traces.at(-1)?.safety[0];
    expect(decision).toMatchObject({ action: 'retreat', acted: true });
    expect(decision?.because).toBe(
      `${t('session.safety.whyHealth', { percent: '10%' })} — n (printed)`
    );
  });

  /*
   * The escape reads what the server said back (todo 06, 2026-09-12). Live,
   * `s` was answered `The door is closed!`, the trace said `acted: true`, and
   * the character rested in the lair it believed it had left. A shut door is
   * the walker's own rung: open it and run again.
   */
  it('opens a shut door on the way out and runs again', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = sent(socket, /open n\r\nn\r\n/);
    /*
     * The move itself, on the wire — not the notice it was decided on. A
     * server cannot refuse a command it has not been sent, and the decision is
     * taken whole prompts before the byte leaves whenever anything else is in
     * flight, which on a real session the entry probes always are.
     */
    const went = sent(socket, /\bn\r\n/);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(RAN));
    await went;
    socket.write('The door is closed!\r\n');
    // And the prompt behind it: the ladder is two commands, and the second
    // waits on the credit the server's own answer carries.
    socket.write('[HP=10]:\r\n');

    expect(await seen).toMatch(/\bn\r\nopen n\r\nn\r\n/);
    expect(
      notices.includes(t('session.safety.escapeOpening', { barrier: 'door', direction: 'n' }))
    ).toBe(true);
    // Not an escape yet: nothing has been recorded as acted.
    expect(traces.flatMap((trace) => trace.safety).some((d) => d.acted)).toBe(false);
  });

  it('falls to the next rung the moment a direction is refused, and records the refusal', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = sent(socket, /\bs\r\n/);
    // The refused move on the wire, for the reason above: the refusal is the
    // server's answer to it, and it cannot answer what it has not received.
    const went = sent(socket, /\bn\r\n/);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(composes(RUNNING, { direction: 'n' })));
    await went;
    socket.write('There is no exit in that direction!\r\n');

    // South, the other printed exit — inside the cooldown, not after it.
    expect(await seen).toMatch(/\bn\r\ns\r\n/);
    const refused = traces.flatMap((trace) => trace.safety).find((d) => d.acted === false);
    expect(refused).toMatchObject({ action: 'retreat', acted: false });
    expect(refused?.refused).toMatch(/no exit in that direction/);
    expect(notices.some(composes(RUNNING, { direction: 's' }))).toBe(true);
  });

  it('does nothing while it is switched off', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping({ enabled: false }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await settled(10);
    expect(notices.some(RAN)).toBe(false);
  });
});

/*
 * The realm roster is maintained for free from what the server volunteers --
 * `player-enters` and `player-arrives-room` -- but neither carries an
 * alignment, so a name that arrives this way is unconfirmed until a `who`
 * says otherwise. That `who` is queued rather than sent on the spot: firing
 * one per arrival would be one per adventurer in a busy room, and the idle
 * tick that already exists coalesces a whole burst into the single `who` that
 * answers all of it.
 */
/*
 * Todo 21, festus 2026-10-03 (`2026-10-03_10-53-22_festus.mudcap.jsonl`
 * t=9693846): one round of three monsters took him from 187 to 94 of 319,
 * under the run line (40%) and the hang-up line (35%) at once, and `ne` and
 * the hang-up went in the same millisecond. The run goes first; the hang-up
 * decides on where it lands.
 */
describe('the run goes before the hang-up', () => {
  const both = () => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    afk: { ...DEFAULT_CONFIG.automation.afk, afterMinutes: 0 },
    onEnterRealm: [],
    rules: [],
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      retreat: {
        ...DEFAULT_CONFIG.automation.safety.retreat,
        enabled: true,
        belowHealth: 0.4,
        whenOutnumbered: 0,
        cooldownMs: 3000
      } as RetreatConfig,
      hangUp: {
        ...DEFAULT_CONFIG.automation.safety.hangUp,
        enabled: true,
        belowHealth: 0.35,
        penalties: false,
        onPlayerInRoom: false
      }
    }
  });
  const why = t('session.safety.whyHealth', { percent: '29%' });

  /** The round that crossed both lines, in the capture's own words. */
  const theRound = async (socket: net.Socket): Promise<void> => {
    socket.write('Health: 319/319 [100%]\r\n');
    socket.write('Overgrown Forest Trail\r\n');
    socket.write('Also here: big stitched zombie.\r\n');
    socket.write('Obvious exits: northeast, south\r\n');
    socket.write('*Combat Engaged*\r\n');
    socket.write('The big stitched zombie claws you for 93 damage!\r\n');
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=94]:\r\n');
  };

  it('runs, waits for the room, and does not hang up where nothing attacks', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: both() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    await theRound(socket);

    await until(() => /\bne\r\n/.test(sent()));
    await until(() => notices.includes(t('session.safety.hangUpAfterRun', { why })));
    expect(manager.state.phase).toBe('connected');

    socket.write('Dirt Path\r\nObvious exits: southwest\r\n[HP=94]:\r\n');
    const refused = t('session.safety.hangUpRunGotOut');
    await until(() => notices.includes(t('session.safety.hangUpNotBut', { why, refused })));
    expect(manager.state.phase).toBe('connected');
    expect(notices.some(composes('session.safety.hangUpStaysOff'))).toBe(false);
  });

  /*
   * Rayzor, 2026-11-16, and Cretin, 2026-11-27: the room printed clear, the
   * monster walked in behind the run, and the client hung up in the second it
   * said the run got out. It runs again first, inside the run's cooldown.
   */
  it('runs again rather than hang up when a monster walks in behind the run', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: both() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    await theRound(socket);
    await until(() => /\bne\r\n/.test(sent()));

    // Neither room is placed, so the run takes the first exit the room lists.
    socket.write('Dirt Path\r\nObvious exits: north, southwest\r\n[HP=94]:\r\n');
    const refused = t('session.safety.hangUpRunGotOut');
    await until(() => notices.includes(t('session.safety.hangUpNotBut', { why, refused })));
    socket.write('big stitched zombie moves into the room from the southwest.\r\n[HP=94]:\r\n');

    await until(() => /\bn\r\n/.test(sent()));
    await until(() => notices.includes(t('session.safety.hangUpAfterFollowed', { why })));
    expect(manager.state.phase).toBe('connected');
    expect(notices).not.toContain(t('session.safety.hangUpRunCaught', { why }));
    expect(notices.some(composes('session.safety.hangUpStaysOff'))).toBe(false);
  });

  /* Rayzor, 2026-11-12: a monster in the room the run landed in is the run caught. */
  it('hangs up rather than run again when a monster is where the run landed', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: both() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    await theRound(socket);
    await until(() => /\bne\r\n/.test(sent()));

    socket.write('Dirt Path\r\nAlso here: big stitched zombie.\r\n');
    socket.write('Obvious exits: southwest, north\r\n[HP=94]:\r\n');

    await until(() => notices.some(composes('session.safety.hangUpStaysOff')));
    // Caught by the zombie standing there, before it lands a blow.
    expect(notices).toContain(t('session.safety.hangUpRunCaught', { why }));
    expect(sent()).not.toMatch(/\b(sw|n)\r\n/);
    expect(notices.some(composes(RUNNING, { direction: 'sw' }))).toBe(false);
  });
});

describe('the roster catch-up', () => {
  /*
   * Three tests, and they are here for the *wiring* — that a line on the wire
   * reaches `Routines`, and that the `who` it decides on reaches the socket.
   *
   * What the routine decides is settled in `Routines.test.ts`, on fake timers:
   * asks on the arrival itself, coalesces a whole room of arrivals into one
   * `who`, holds off for a minute afterwards, asks nothing when nobody
   * unlisted has arrived, forgets on a new connection. Those ran here too,
   * through a real socket and a real clock, at two and a half seconds each for
   * an assertion the unit test makes in under a millisecond. The one that only
   * restated the unit test — asking nothing when nobody has arrived — is gone;
   * these three each prove a hookup no unit test can see.
   */
  const catchingUp = () => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    /*
     * A quarter-second quiet period. Shorter than any options file may hold —
     * `normalizeConfig` clamps this to 5 — because what is under test is the
     * hookup either side of the tick, not the length of the wait, and the real
     * value would make each of these cost six seconds.
     */
    idle: { enabled: true, afterSeconds: 0.25, command: 'l' },
    onEnterRealm: [],
    onPartyChange: '',
    rules: []
  });

  /**
   * Everything the client has committed to the wire, polled rather than read
   * after one fixed sleep.
   *
   * `who` is not the first thing this tick sends -- the keep-alive goes out
   * first, and `who` follows once `CommandQueue`'s own `minGapMs` pacing gap
   * has passed. A tick's *own* firing time drifts against real timers besides,
   * so a wait sized for the nominal schedule can end a few hundred
   * milliseconds before the pacing gap actually clears it -- which is a test
   * being impatient, not the feature being slow. Polling for the pattern (or
   * giving up at the deadline) is what `until()` already does for a notice;
   * this is the same idea against the raw bytes, because nothing here emits
   * one.
   */
  const untilSent = async (
    socket: net.Socket,
    pattern: RegExp,
    timeoutMs = 4000
  ): Promise<string> => {
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const text = Buffer.concat(chunks).toString('latin1');
      if (pattern.test(text) || Date.now() > deadline) return text;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  /** In the realm, which is what arms the idle clock, and quiet since. */
  const inTheRealm = async (socket: net.Socket): Promise<void> => {
    socket.write('[HP=10]:\r\n');
    await until(() => manager!.character.phase === 'in-game');
  };

  it('queues `who` for the next idle tick once somebody unlisted is noticed', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: catchingUp() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await inTheRealm(socket);

    const seen = untilSent(socket, /\bwho\b/);
    socket.write('Vaelor just entered the Realm.\r\n');
    expect(await seen).toMatch(/\bwho\b/);
  });

  it('does the same for somebody unlisted walking into the room', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: catchingUp() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await inTheRealm(socket);

    const seen = untilSent(socket, /\bwho\b/);
    socket.write('Vaelor walks into the room from the north.\r\n');
    expect(await seen).toMatch(/\bwho\b/);
  });

  it('does not ask a second time inside the debounce window', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: catchingUp() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await inTheRealm(socket);

    /*
     * One collector for the whole exchange, unlike the two tests above:
     * `untilSent` attaches its own listener and sees only what arrives after
     * it, so counting across two waits needs a single running record.
     */
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');
    const settle = async (pattern: RegExp, timeoutMs = 4000): Promise<string> => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (pattern.test(wire()) || Date.now() > deadline) return wire();
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };

    socket.write('Vaelor just entered the Realm.\r\n');
    expect(await settle(/\bwho\b/)).toMatch(/\bwho\b/);

    /*
     * The listing that answers it. A batch completes on the status line that
     * follows it, same as a real `who` reply, so the row alone would never
     * close the batch and `onWhoListing` would never fire.
     */
    socket.write('             Current Adventurers\r\n');
    socket.write('             ===================\r\n');
    socket.write('             Vaelor                -  Apprentice\r\n');
    socket.write('[HP=10]:\r\n');
    await until(() => manager!.character.online.some((entry) => entry.name === 'Vaelor'));

    // A second arrival, seconds later. Real news, and still not worth a second
    // command: the debounce is a minute and the listing just stamped it.
    socket.write('Soul just entered the Realm.\r\n');

    /*
     * Two keep-alives, which is the proof the idle tick fired at all — the
     * catch-up drains on that tick too, so a run where no tick happened would
     * satisfy "no second `who`" without testing anything.
     */
    const seen = await settle(/(^|\n)l\r\n[\s\S]*\nl\r\n/);
    expect(seen).toMatch(/l\r\n/);
    expect(seen.match(/\bwho\b/g) ?? []).toHaveLength(1);
  });
});

/*
 * The client's own status line in the prompt's place (`ui.statline`): read
 * off the prompt as it arrives, drawn over exactly the prompt's bytes, and
 * refused out loud when it would not fit the row.
 */
describe('the status line the player designed', () => {
  const design: RewriteDesign = {
    name: 'Mine',
    entity: 'statline',
    enabled: true,
    template: 'HP {hp}/{hpMax}{state}'
  };
  const rewrites = (statline: RewriteDesign): RewritesUiConfig => ({
    bands: { hp: [], mana: [] },
    designs: [statline]
  });
  const PROMPT = '\x1b[1;32m[HP=100/150,MA=50/50 (Resting) ]:\x1b[0m';

  it('draws it over the prompt the moment the prompt arrives', async () => {
    const painted: string[] = [];
    const { sink } = collect();
    manager = build({ ...sink, data: (chunk) => painted.push(chunk.text) });
    manager.configure(DEFAULT_CONFIG.automation, DEFAULT_CONFIG.connection.login, rewrites(design));
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(PROMPT);
    await until(() => manager!.character.vitals.hp === 100);
    const shown = painted.join('');
    expect(shown).toContain('HP 100/150 (Resting)');
    expect(shown).not.toContain('[HP=100/150');
  });

  it("refuses one wider than the row, once, and draws the realm's own", async () => {
    const painted: string[] = [];
    const { sink, notices } = collect();
    manager = build({ ...sink, data: (chunk) => painted.push(chunk.text) });
    manager.configure(
      DEFAULT_CONFIG.automation,
      DEFAULT_CONFIG.connection.login,
      rewrites({ ...design, template: `${'x'.repeat(80)}{hp}` })
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(PROMPT);
    /*
     * Waited on the **paint**, not on the vitals.
     *
     * The two arrive by different paths and the paint is the later one: a
     * prompt still arriving is held (`PARTIAL_DELAY_MS`) while the tracker has
     * already read the figures off it, so `hp === 100` says nothing about
     * whether the row has been written yet. Under a loaded suite this failed
     * about one run in three, on the assertion below rather than on the one it
     * was really about.
     */
    await until(() => painted.join('').includes('[HP=100/150'));
    /*
     * Matched on the sentence, not on the bare figure.
     *
     * 83 is the width the design comes to — and it is also two digits that
     * turn up inside the ephemeral port the kernel handed this test's server,
     * which `connecting` and `connected` both print. A filter on `'83'` alone
     * counted those two notices as refusals on roughly one run in four, and
     * which run failed was decided by the port allocator rather than by
     * anything the client did.
     */
    expect(notices.filter(composes('session.statline.tooWide', { cells: 83 }))).toHaveLength(1);
  });
});

/*
 * Todo 73: a listing's folded rows stay `unknown` until the batch closes, so
 * the sink is told they belong to a listing and the unread tally skips them.
 * The fold is CharacterTracker.test.ts's, from captures/065:193.
 */
describe('a listing reaching the sink', () => {
  it("marks a pack row the server folded as the listing's, not a line nothing read", async () => {
    const seen: Array<{ type: string; text: string; collecting: boolean }> = [];
    const { sink } = collect();
    manager = build({
      ...sink,
      block: (block, collecting) => seen.push({ type: block.type, text: block.text, collecting })
    });
    manager.configure(
      { ...DEFAULT_CONFIG.automation, enabled: false },
      DEFAULT_CONFIG.connection.login
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=709]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 709);
    socket.write(
      'You are carrying 12 platinum pieces, sunstone wristband (Wrist),\r\n' +
        'rope and grapple, magma amulet, vorpal sword, severed head of Irikani\r\n' +
        'Wealth: 120000 copper farthings\r\n' +
        'Encumbrance: 3304/4800 - Heavy [68%]\r\n' +
        '[HP=708]:'
    );
    // The closing prompt is the positive control: the batch has been sent.
    await until(() => manager!.character.vitals.hp === 708);
    const row = seen.find((block) => block.text.startsWith('rope and grapple'));
    expect(row).toMatchObject({ type: 'unknown', collecting: true });
    expect(seen.some((block) => block.type === 'unknown' && !block.collecting)).toBe(false);
  });
});

/*
 * A listing the client draws itself (`ui.rewrites`): the pack's lines are
 * withheld and the table drawn at the prompt that ends them, with the equip
 * gate's glyph beside each row.
 */
describe('a listing the player has the client draw', () => {
  /**
   * The pack drawn by the client, with automation off: its own `rm` on
   * arrival opens a quiet window this host never answers, and a listing
   * inside one is withheld as that answer.
   */
  const drawPack = (session: SessionManager): void =>
    session.configure(
      { ...DEFAULT_CONFIG.automation, enabled: false },
      DEFAULT_CONFIG.connection.login,
      {
        ...DEFAULT_CONFIG.ui.rewrites,
        designs: DEFAULT_CONFIG.ui.rewrites.designs.map((design) =>
          design.entity === 'inventory' ? { ...design, enabled: true } : design
        )
      }
    );

  it('draws the pack as a table in place of the listing, at the prompt', async () => {
    const painted: TimedChunk[] = [];
    const { sink } = collect();
    const book = new MarkBook({ lines: 100 });
    manager = build({ ...sink, data: (chunk) => painted.push(chunk) }, { marks: book });
    drawPack(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 148);
    socket.write(
      'i\r\n' +
        'You are carrying rope and grapple, 6 torch.\r\n' +
        'You have the following keys: bone key.\r\n' +
        'Wealth: 47000 copper farthings\r\n' +
        'Encumbrance: 1744/4128 - Medium [42%]\r\n' +
        '[HP=148/MA=5]:'
    );
    await until(() => manager!.character.inventory.keys.length === 1);
    await until(() => painted.some((chunk) => chunk.text.includes('Keys:')));
    const shown = painted.map((chunk) => chunk.text).join('');
    const plain = shown.replace(/\x1b\[[0-9;]*m/g, '');
    expect(plain).not.toContain('You are carrying');
    expect(plain).toContain('Keys: bone key');
    expect(plain).toContain(`4 ${t('rewrites.coins.platinum')}, 70 ${t('rewrites.coins.gold')}`);
    expect(plain).toContain('6 torch');
    // The header names the columns; the rows line up under them.
    expect(plain).toMatch(
      new RegExp(
        `${escapeRegExp(t('rewrites.labels.item'))}\\s+${escapeRegExp(t('rewrites.labels.weight'))}`
      )
    );
    expect(plain.indexOf('Keys:')).toBeGreaterThan(plain.indexOf('6 torch'));
    expect(plain.lastIndexOf('[HP=148/MA=5]:')).toBeGreaterThan(plain.indexOf('Keys:'));
    // Every carried thing carries the pack card's control, sent as the realm's verb.
    const marks = book.painted(
      painted.flatMap((chunk) => chunk.lines ?? []).map((line) => line.id)
    );
    const actions = marks.flatMap((entry) => entry.mark?.inline ?? []).filter((g) => g.commands);
    expect(actions.map((g) => g.commands?.[0])).toEqual(['wear rope and grapple', 'wear torch']);
  });

  /* Soul's wire, themajorbbs 2026-11-27: the header's first words came 9ms ahead of the rest. */
  it('draws the pack when the header comes in a packet of its own', async () => {
    const painted: TimedChunk[] = [];
    const { sink } = collect();
    manager = build({ ...sink, data: (chunk) => painted.push(chunk) });
    drawPack(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=310/310,MA=64/64]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 310);
    socket.write('\x1b[0;37;40m\x1b[79D\x1b[KYou are carrying 55 platinum pieces,');
    // The first packet is read on its own before the second is sent.
    await new Promise((resolve) => setTimeout(resolve, 30));
    socket.write(
      ' 47 gold crowns, rope and\r\ngrapple, 6 brass lamp\r\n' +
        '\x1b[79D\x1b[K\x1b[0;37;40mYou have no keys.\r\n' +
        '\x1b[0;32mWealth: \x1b[36m554700 copper farthings\r\n' +
        '\x1b[0;32mEncumbrance: \x1b[36m5562/8412 - \x1b[33mMedium [66%]\x1b[0m\r\n' +
        '\x1b[79D\x1b[K\x1b[0;36m[HP=310/310,MA=64/64]:'
    );
    await until(() => painted.some((chunk) => chunk.text.includes('Keys:')));
    const plain = painted
      .map((chunk) => chunk.text)
      .join('')
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    expect(plain).not.toContain('You are carrying');
    expect(plain).toContain('6 brass lamp');
  });

  /* Festus's wire, 2026-11-03: the folded `southwest` was painted alone, uncoloured. */
  it('draws an exit list the server wrapped as one line, every exit in it', async () => {
    const painted: TimedChunk[] = [];
    const { sink } = collect();
    // Placed, or the design draws nothing: a room the client has not placed is printed as sent.
    const ways = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
    const world = worldOf([
      {
        m: 1,
        r: 1,
        n: 'Blackwood Forest, Webbed Lair',
        x: Object.fromEntries(ways.map((way, at) => [way, { m: 1, r: at + 2 }]))
      },
      ...ways.map((_, at) => ({ m: 1, r: at + 2, n: 'Blackwood Forest', x: {} }))
    ]);
    manager = build({ ...sink, data: (chunk) => painted.push(chunk) }, { world });
    manager.configure(
      { ...DEFAULT_CONFIG.automation, enabled: false },
      DEFAULT_CONFIG.connection.login,
      {
        ...DEFAULT_CONFIG.ui.rewrites,
        designs: DEFAULT_CONFIG.ui.rewrites.designs.map((design) =>
          design.entity === 'room' ? { ...design, enabled: true } : design
        )
      }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(
      'Blackwood Forest, Webbed Lair\r\n' +
        '\x1b[0;32mObvious exits: north, south, east, west, northeast, northwest, southeast,\r\n' +
        'southwest\r\n' +
        '[HP=633/633,MA=141/155]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.character.room.number === 1);
    expect(manager.character.room.exits).toHaveLength(8);
    await until(() => painted.some((chunk) => chunk.text.includes('[HP=633')));
    const plain = painted
      .map((chunk) => chunk.text)
      .join('')
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    expect(plain).toContain(
      'Obvious exits: north, south, east, west, northeast, northwest, southeast, southwest\r\n'
    );
    expect(plain).not.toContain('\r\nsouthwest\r\n');
  });
});

/*
 * `Marks` reads a name line's arrivals off the first state it is handed once
 * the line's `Obvious exits:` is marked, so that state must already be the
 * room block applied: the exits line is marked and then acted on in the same
 * pass, with no other line's state between (todo 20261029-1347-01).
 */
describe('the console marks around a step', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('see the step applied in the first state after the exits line is marked', async () => {
    const order: string[] = [];
    const markFor = Marks.prototype.markFor;
    vi.spyOn(Marks.prototype, 'markFor').mockImplementation(function (this: Marks, block) {
      order.push(`mark ${block.type}`);
      return markFor.call(this, block);
    });
    const onCharacter = Marks.prototype.onCharacter;
    vi.spyOn(Marks.prototype, 'onCharacter').mockImplementation(function (this: Marks, state) {
      order.push(`state ${state.room.name} ${state.room.arrival}`);
      onCharacter.call(this, state);
    });
    const { sink } = collect();
    manager = build(sink, { marks: new MarkBook({ lines: 100 }) });
    manager.configure(
      { ...DEFAULT_CONFIG.automation, enabled: false },
      DEFAULT_CONFIG.connection.login,
      DEFAULT_CONFIG.ui.rewrites
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));
    socket.write('Sewer Tunnel\r\nObvious exits: north\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    manager.send('n\r');
    await until(() => Buffer.concat(received).toString('latin1').includes('n\r\n'));
    order.length = 0;
    socket.write('Sewer Tunnel\r\nObvious exits: south\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    // The positive control: the step reached the character.
    await until(() => manager!.character.room.arrival === 1);
    const exits = order.indexOf('mark room-exits');
    expect(exits).toBeGreaterThan(-1);
    expect(order.slice(exits + 1).find((entry) => entry.startsWith('state'))).toBe(
      'state Sewer Tunnel 1'
    );
  });
});

describe('a quiet command asked from a card', () => {
  /*
   * The smoke run's sequence, at the process boundary the harness reads: the
   * entry probes go out and only `rm` is answered; the player pastes half a
   * line and then types a `look` the host never answers; seconds pass; the
   * Room card asks `rm`. The answer must reach the line record — that is the
   * positive control — and never the console. Written while the harness's
   * version of this check was failing on a clean tree and this replica was
   * not, so that whichever half moves next is caught by name.
   */
  it('reaches the record and never the console, even behind an unanswered look', async () => {
    const painted: string[] = [];
    const { sink, lines } = collect();
    manager = build({ ...sink, data: (chunk) => painted.push(chunk.text) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => {
      received.push(chunk);
      // The one command this host answers, the way the realm answers it.
      if (/(^|\n)rm\r?\n/.test(chunk.toString('latin1'))) {
        socket.write(
          Buffer.from(
            'rm\r\nLocation: 1,2140\r\n\r\n\x1b[1;32m[HP=98/MA=50]:\x1b[0m' + PROMPT_REPAINT,
            'latin1'
          )
        );
      }
    });
    socket.write(
      '\x1b[1;36mNewhaven, Village Entrance\x1b[0m\r\n' +
        '\x1b[0;32mObvious exits: \x1b[1;33mnorth\x1b[0m\r\n' +
        '\x1b[1;32m[HP=100/MA=50]:\x1b[0m' +
        PROMPT_REPAINT
    );
    await until(() => manager!.character.phase === 'in-game');
    const sentRm = (): number =>
      (
        Buffer.concat(received)
          .toString('latin1')
          .match(/rm\r\n/g) ?? []
      ).length;
    await until(() => sentRm() === 1);
    // Acknowledge the other probes, then end on an unterminated prompt and GA.
    socket.write(
      ('\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n'.repeat(5) +
        '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ') as string
    );
    socket.write(Buffer.from([0xff, 0xf9]));
    await until(() => lines.some((line) => line.plain === 'Location: 1,2140'));
    expect(painted.join('')).not.toContain('Location: 1,2140');

    manager.send('smoke-paste-123');
    manager.send('look\r');
    await until(() => Buffer.concat(received).toString('latin1').includes('look\r\n'));
    // Longer than the feed writes an unacknowledged command off after.
    await new Promise((resolve) => setTimeout(resolve, ABANDON_MS + 200));

    expect(manager.ask('rm')).toBe(true);
    await until(() => sentRm() === 2, 6000);
    await until(() => lines.filter((line) => line.plain === 'Location: 1,2140').length === 2);
    await new Promise((resolve) => setTimeout(resolve, 200));

    const fed = painted.join('');
    expect(fed).not.toContain('Location: 1,2140');
    expect(fed).not.toMatch(/(?:\n|\[K)rm\r\n/);
    expect(fed).toContain('Obvious exits: ');
  }, 15000);
});

/*
 * The queue's credit is the prompt (todo 07). The `session` domain also holds
 * `command-echo` — the server repeating a command it has *not* finished with —
 * and crediting the whole domain made every command pay for the next one:
 * fifteen went out between two prompts and GreaterMUD answered *Why don't you
 * slow down for a few seconds?*, which `GMUDInGameState.Process` sends at
 * exactly fifteen queued.
 */
describe('what counts as the server being ready for the next command', () => {
  it('spends one credit per prompt, and an echo of our own command is not one', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    /*
     * Automation on — `ask` is refused without it — but with nothing asked on
     * the way in, so the entry batch is not competing for the window with what
     * this case sends. A window of one makes every credit visible, and a long
     * acknowledgement timeout keeps the stall reclaim out of the measurement:
     * what is being asserted is which *line* releases a command.
     */
    manager.configure(
      {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        onEnterRealm: [],
        pacing: { window: 1, minGapMs: 10, ackTimeoutMs: 30_000 }
      },
      DEFAULT_CONFIG.connection.login
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('[HP=98/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 98);

    const typed = (): string[] =>
      Buffer.concat(chunks)
        .toString('latin1')
        .split('\r\n')
        .filter((line) => line.length > 0);
    /*
     * Three more asked for behind whatever the realm-entry routines want. Which
     * of them goes first is those modules' business and not this case's: what
     * is asserted is that the wire holds **one** until the server answers.
     */
    for (const command of ['rm', 'exp', 'gb']) expect(manager.ask(command)).toBe(true);
    await until(() => typed().length === 1);
    const first = typed()[0]!;

    /*
     * The server echoing what it was given, on its own line. This is the line
     * that used to hand the credit straight back — with it counted, every
     * command paid for the next and fifteen went out between two prompts.
     *
     * A positive control on the negative: the echo really was read (it reaches
     * the classifier, which types it `command-echo`), and the queue still did
     * not send. Without the control, a framing regression that swallowed the
     * line would pass this as though the rule worked.
     */
    socket.write(`${first}\r\n`);
    await until(() => lines.some((line) => line.plain.trim() === first));
    expect(typed()).toEqual([first]);

    // A prompt is the credit, and it releases exactly one.
    socket.write('[HP=98/MA=50]:' + PROMPT_REPAINT);
    await until(() => typed().length === 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(typed()).toHaveLength(2);
  }, 15000);
});

describe('asking another player from the palette', () => {
  it('telepaths the question at them, once in the realm, and refuses at a menu', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    // Not in the realm yet: a telepath typed at a menu is a menu answer.
    expect(manager.askRemote('Soul', 'health')).toBe(false);

    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    expect(manager.askRemote('Soul', 'health')).toBe(true);
    await until(() => Buffer.concat(received).toString('latin1').includes('/Soul @health\r\n'));
  });

  /* The arbiter's answer, not the session's: a repeat of a question still
     waiting is coalesced into it, and the palette is told nothing went out. */
  it('reports a repeat of a question still waiting as not sent', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // Hold the queue the way a half-typed line does, so the first ask waits.
    manager.send('l');
    expect(manager.askRemote('Soul', 'health')).toBe(true);
    expect(manager.askRemote('Soul', 'health')).toBe(false);
  });
});

/* `party.askHealth` asks the player a party join names. */
describe('asking the party for its numbers', () => {
  it('asks a member who just joined and not one who just left', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        remotes: { ...DEFAULT_CONFIG.automation.remotes, enabled: true }
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));
    const wire = (): string => Buffer.concat(received).toString('latin1');
    const askedSoul = (): number => wire().split('/Soul @health\r\n').length - 1;

    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Soul started to follow you.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => askedSoul() === 1);

    socket.write('Soul is no longer following you.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.party.members.length === 0);
    // The positive control: a question queued after the leave reaches the wire.
    expect(manager.askRemote('Yang', 'health')).toBe(true);
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => wire().includes('/Yang @health\r\n'));
    expect(askedSoul()).toBe(1);
  });
});

/*
 * Todo 20261031-1156-01: a member's shared sheet reaches the cures the
 * session runs, through the `peerSheets` port, on a realm that prints no `P`.
 */
describe('a shared sheet on the party', () => {
  it('cures the member its own client says is poisoned, once the sheet says so', async () => {
    let sheets: SharedSheet[] = [];
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        spells: {
          ...DEFAULT_CONFIG.automation.spells,
          minMana: 0,
          healParty: true,
          cures: { ...DEFAULT_CONFIG.automation.spells.cures, poison: 'cure poison' }
        }
      },
      peerSheets: () => sheets
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));
    const wire = (): string => Buffer.concat(received).toString('latin1');

    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Soul started to follow you.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.party.members.some((m) => m.name === 'Soul'));
    sheets = [sharedSheet('Soul', { afflictions: afflicted('poisoned') })];
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => wire().includes('cure poison Soul\r\n'));
  });
});

/*
 * A Goto or a Loop pressed in an unplaced room asks first (todo 812): the
 * wait is ended by the answer itself, off the character's own publish, not by
 * its clock, which would end it false.
 */
describe('placing the character before a plan', () => {
  it('asks with the locate word and ends the wait on its answer', async () => {
    const { sink } = collect();
    manager = build(sink, { world: haven() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    expect(manager.character.room.number).toBeNull();

    /*
     * The arbiter's acceptance rather than the wire, as the counters' tests
     * do: entering the realm may have asked `rm` already, and this host prints
     * one prompt, so which one reaches the socket when is `CommandQueue`'s.
     * The locate's own reason is what says `placed()` asked.
     */
    const reason = t('session.loop.locateReason');
    const askedHere = (): boolean => {
      const { queue, sent } = manager!.automation;
      return [...queue.pending, ...sent].some((it) => it.command === 'rm' && it.reason === reason);
    };
    expect(askedHere()).toBe(false);
    const placed = manager.locating.placed();
    await until(askedHere);
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: north, south\r\n');
    expect(await placed).toBe(true);
    expect(manager.character.room.number).toBe(2);
  });

  /*
   * Todo 762: a realm without the word refuses the first `rm`, and that is the
   * answer. The wait used to run its whole window and then say a second thing
   * about the same ask.
   */
  it('ends the wait on the realm refusing the word, said once', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    const started = Date.now();
    const placed = manager.locating.placed();
    socket.write('You say "rm"\r\n');
    expect(await placed).toBe(false);
    // Well inside the window: the refusal ended it, not the lapse.
    expect(Date.now() - started).toBeLessThan(tuning().session.locateResolveMs);
    expect(notices).toContain(t('session.loop.locateUnavailable', { command: 'rm' }));
    expect(notices.some(composes('session.loop.locateUnresolved'))).toBe(false);
  });
});

/*
 * Todo 768: a `sys go` the realm refused left its coordinates armed, and a
 * dark room has no name to check them against, so the next step into the dark
 * was placed where the refused command pointed. The wire as
 * `2026-09-19_00-44-05_vaelor2` has it: the typed echo, then the refusal glued
 * to the prompt, where no echo names the command it answers.
 */
describe('a sys go the realm refused', () => {
  const pits = (): WorldGraph =>
    worldOf([
      { m: 1, r: 1, n: 'Shore', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Black Pit', li: -200, x: { w: { m: 1, r: 1 } } },
      { m: 2, r: 5, n: 'Black Pit', li: -200, x: {} }
    ]);

  it('places the next dark room by the step, not by the refused coordinates', async () => {
    const { sink, lines } = collect();
    manager = build(sink, { world: pits() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Shore\r\nObvious exits: east\r\n[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 1);

    manager.send('sys go 2 5\r');
    socket.write(
      `sys go 2 5\r\n${PROMPT_REPAINT}[HP=34]:Command not allowed in live realm.\r\n${PROMPT_REPAINT}[HP=34]:`
    );
    await until(() => lines.some((line) => line.plain.includes('Command not allowed')));
    manager.send('e\r');
    socket.write(
      "\r\nThe room is pitch black - you can't see anything\r\n[HP=34]:" + PROMPT_REPAINT
    );
    await until(() => manager!.character.room.number !== 1);
    expect([manager.character.room.map, manager.character.room.number]).toEqual([1, 2]);
  });
});

/**
 * The three-room world the retreat and death tests place a character in: the
 * lair at 1/3, the road at 1/2 and the haven at 1/1, in a line.
 */
function haven(): WorldGraph {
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

/*
 * The plan to a step is priced from where the character stands, and a later
 * ask supersedes one still pricing.
 *
 * The card asks again at every room and every pack change, so the chain an
 * earlier ask started stops at its next leg rather than spending nine A*s on
 * the socket's thread for an answer the card will drop.
 */
describe('the plan to a step', () => {
  /**
   * Two rooms and one quest whose only step is an ask in the second — or,
   * `buying`, one that takes a waterskin the counter in the first sells.
   */
  function questWorld(buying = false): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-plan-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: buying ? 47 : 25,
      source: 'test',
      rooms: 2,
      generatedAt: 'x',
      ...(buying
        ? {
            items: [{ id: 283, n: 'waterskin', price: 25, cur: 1 }],
            shops: [{ id: 3, n: 'General Store', items: [283], markup: 100 }]
          }
        : {}),
      quests: [
        {
          id: 134,
          name: 'TestQuest',
          steps: [
            {
              block: 1,
              who: 'Sage',
              room: '1/2',
              say: ['hello'],
              needs: [],
              takes: buying ? [{ id: 283, name: 'waterskin' }] : [],
              gives: [],
              to: 1
            }
          ]
        }
      ]
    });
    const rooms = [
      { m: 1, r: 1, n: 'Shore', x: { e: { m: 1, r: 2 } }, ...(buying ? { s: 3 } : {}) },
      { m: 1, r: 2, n: 'Middle Road', x: { w: { m: 1, r: 1 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n')
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  }

  const still: AutomationConfig = {
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false }
  };

  /** Connects and places the character on the shore. */
  async function placed(buying = false): Promise<void> {
    const { sink } = collect();
    manager = build(sink, { world: questWorld(buying), automation: still });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    socket.write('Location:            1,1\r\nShore\r\nObvious exits: east\r\n');
    await until(() => manager!.character.room.number === 1);
  }

  it('prices the step from where the character stands', async () => {
    await placed();
    const plan = await manager!.questDesk.plan(1, null);
    expect(plan?.from).toBe('1/1');
    expect(plan?.steps[0]?.moves).toBe(1);
  });

  // Todo 00: the counter's price on the row, and the whole set against the purse.
  it('prices what it buys, and calls an unread purse unread rather than short', async () => {
    await placed(true);
    const plan = await manager!.questDesk.plan(1, null);
    const source = plan?.steps[0]?.items[0]?.source;
    expect(source).toMatchObject({ how: 'buy', copper: 500 });
    // Charm unread, so priced at its floor: ten percent on.
    expect(plan?.cash).toEqual({ owed: 550, unpriced: 0, purse: null, short: false });
  });

  it('answers null to an ask a later one superseded', async () => {
    await placed();
    const first = manager!.questDesk.plan(1, null);
    const second = manager!.questDesk.plan(1, null);
    expect(await first).toBeNull();
    expect((await second)?.from).toBe('1/1');
  });

  /*
   * Todo 743: the rank a quest was watched reaching is the character's who
   * watched it. A reroll at the menu walked back in holding the old one's
   * rank, which outranked the new one's complete listing, so a run marked
   * steps done that this character never did. Since 2026-11-18 the rank is
   * kept in the character's record, so it is still held at the menu; the
   * newer listing answers for the counter, and Forget empties the record.
   */
  describe('and the character that watched a rank gone', () => {
    const questing: AutomationConfig = { ...still, quests: { ...still.quests, enabled: true } };
    const beside = 'Location:            1,2\r\nMiddle Road\r\nObvious exits: west\r\n';

    /** A record that keeps the ranks watched as `Belongings` does, and empties them at a forget. */
    function keeping(): CharacterRecord {
      let kept: QuestWatched = NOTHING_WATCHED;
      return {
        ...NO_RECORD,
        recallQuestWatched: () => kept,
        rememberQuestWatched: (watched) => void (kept = watched),
        forget: () => {
          kept = NOTHING_WATCHED;
          return true;
        }
      };
    }

    /** In the realm beside the Sage, every map the window is sent kept in `pushed`. */
    async function withTheSage(pushed: QuestWatched[]): Promise<net.Socket> {
      const { sink } = collect();
      sink.questSaid = (progress) => pushed.push(progress);
      manager = build(sink, { world: questWorld(), automation: questing });
      manager.useRealm(NO_REALM_PLAYERS, keeping());
      await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
      const socket = await client();
      socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT + beside);
      await until(() => manager!.character.room.number === 2);
      return socket;
    }

    /** The Sage asked: rank 1 watched, and the window told. */
    async function askTheSage(pushed: QuestWatched[]): Promise<void> {
      manager!.send('ask sage hello\r');
      await until(() => manager!.questProgress[134]?.to === 1);
      // The one map sent: connect's reset held nothing, so it sent nothing.
      expect(pushed.map((map) => map[134]?.to)).toEqual([1]);
    }

    it('keeps it at the menu, and runs the next character from its own listing', async () => {
      const pushed: QuestWatched[] = [];
      const socket = await withTheSage(pushed);
      await askTheSage(pushed);

      socket.write('You will exit after a period of silent meditation.\r\n[PARADIGM]:');
      await until(() => manager!.character.phase !== 'in-game');
      // The record kept it, so the same character walking back in has lost nothing.
      expect(manager!.questProgress[134]?.to).toBe(1);
      expect(pushed).toEqual([{ 134: expect.anything() }]);

      // Back in as somebody else, whose complete listing holds no counter 134.
      socket.write(
        ['[HP=40/MA=10]:' + PROMPT_REPAINT + beside + 'Race', 'AC(2)                      50', '']
          .concat(['GrantedAbilities', '', '[HP=40/MA=10]:', ''])
          .join('\r\n')
      );
      await until(
        () =>
          manager!.character.abilities?.complete === true && manager!.character.room.number === 2
      );
      expect(await manager!.questDesk.run(1, null)).toBeNull();
      // Step one is this character's to do, not assumed done off the last one's rank.
      expect(manager!.questDesk.progress).toMatchObject({
        status: 'running',
        steps: [{ block: 1, state: 'now' }]
      });
    });

    it('forgets it with the character the player chose to forget', async () => {
      const pushed: QuestWatched[] = [];
      await withTheSage(pushed);
      await askTheSage(pushed);

      expect(manager!.forgetCharacter()).toBe(true);
      expect(manager!.questProgress).toEqual({});
      expect(pushed.at(-1)).toEqual({});
    });
  });
});

/*
 * Which way out, and how the client knew it.
 *
 * Four rungs, and each is strictly better than the one under it, which is why
 * none of them is a setting: retrace the trail, then an exit that doubles back
 * onto it, then an exit the realm can place, then an exit the room printed.
 * `Travel.wayOut` has the argument; these are the rungs.
 *
 * The suite exists because the thing it replaced could not be tested: the old
 * `flee` strategy sent a word, and a word reaching the socket looks identical
 * whether the server has that command or not.
 */
describe('which way out', () => {
  const escaping = (over: Partial<RetreatConfig> = {}): AutomationConfig => ({
    ...quiet,
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      retreat: {
        ...DEFAULT_CONFIG.automation.safety.retreat,
        enabled: true,
        belowHealth: 0.3,
        cooldownMs: 3000,
        ...over
      } as RetreatConfig
    }
  });

  /**
   * The strongest rung, and the one the whole change is for.
   *
   * The character walks north into the lair and is then attacked. The escape
   * has to send `s` — the reverse of the move it is *known* to have made,
   * which is the only exit here that names a room this character was standing
   * in, alive, a moment ago.
   *
   * Measured against the failure it fixes
   * (`logs/2026-09-02_21-04-28_festus.mudcap.jsonl` t=418517): a loop sent `n`,
   * combat re-opened 2ms later and stopped the walk, and the room arrived
   * 1,244ms after that. The walker never confirmed that step, so the history it
   * kept still pointed at the room behind — and the escape said *no confirmed
   * step to retrace* while standing in a room it had walked into itself. The
   * trail is the tracker's now and records the move whoever sent it, so this
   * case is answered whether a walker was involved or not: nothing here starts
   * a walk.
   */
  it('retraces the move the character is known to have made', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);

    // The player types it. Nothing about the trail is the walker's.
    manager.send('n\r\n');
    socket.write('Rat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes('session.safety.escapeRetrace', { direction: 's' })));
    await until(() => /\bs\r\n/.test(seen()));
  });

  /*
   * Festus at the Crimson Fortress (paramud, 2026-10-09 t=4558): fought in the
   * hallway 15/1073 having come west from 15/1071, he ran east the way he came
   * and three monsters followed him twice. West was the Main Gate, which is in
   * no monster's group, so nothing could have followed him there.
   */
  it('runs into a room no monster can follow into before retracing', async () => {
    const { sink, notices } = collect();
    const world = worldOf([
      { m: 1, r: 10, n: 'Main Gate', nf: 1, x: { e: { m: 1, r: 11 } } },
      { m: 1, r: 11, n: 'West Hallway', x: { w: { m: 1, r: 10 }, e: { m: 1, r: 12 } } },
      { m: 1, r: 12, n: 'East Hallway', x: { w: { m: 1, r: 11 } } }
    ]);
    manager = build(sink, { world, automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,12\r\nEast Hallway\r\nObvious exits: west\r\n');
    await until(() => manager!.character.room.number === 12);

    manager.send('w\r\n');
    socket.write('West Hallway\r\nObvious exits: east, west\r\n');
    await until(() => manager!.character.room.number === 11);

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() =>
      notices.some(
        composes('session.safety.escapeUnfollowed', { direction: 'w', room: 'Main Gate' })
      )
    );
    await until(() => /\bw\r\n[\s\S]*\bw\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.escapeRetrace'))).toBe(false);
  });

  /*
   * Todo 20261103-0140-01: Vaelor's walk stopped in the Silver River and nothing
   * moved him out; 63 to -4 in five seconds. A room the world database gives no
   * damage counts once the game takes health there twice out of a fight.
   */
  it('leaves a room that hurts every tick, back the way it came, with nothing taking it anywhere', async () => {
    const { sink, notices } = collect();
    const world = worldOf([
      { m: 1, r: 20, n: 'Riverbank', x: { e: { m: 1, r: 21 } } },
      { m: 1, r: 21, n: 'Fast River', x: { w: { m: 1, r: 20 } } }
    ]);
    manager = build(sink, { world, automation: escaping() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,20\r\nRiverbank\r\nObvious exits: east\r\n');
    await until(() => manager!.character.room.number === 20);
    manager.send('e\r\n');
    socket.write('Fast River\r\nObvious exits: west\r\n');
    await until(() => manager!.character.room.number === 21);

    socket.write('The river bashes you up against some rocks!\r\n[HP=84]:\r\n');
    await settled(84);
    expect(seen()).not.toMatch(/\bw\r\n/);
    socket.write('The river bashes you up against some rocks!\r\n[HP=66]:\r\n');
    await until(() => /\bw\r\n/.test(seen()));
    expect(
      notices.some(
        composes('session.harm.leavingBack', {
          because: t('session.harm.because', { spell: t('session.harm.unlisted') }),
          direction: 'west'
        })
      )
    ).toBe(true);
  });

  /** At Haven Hall with a two-step route north to the Rat Lair under way. */
  async function walkingToTheLair(): Promise<{ socket: net.Socket; seen: () => string }> {
    const world = haven();
    // Auto-combat on: a route holds only for a fight something is fighting.
    const automation = escaping();
    manager = build(collected.sink, { world, automation });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    socket.write('Location:            1,1\r\nHaven Hall\r\nObvious exits: north\r\n');
    await until(() => manager!.character.room.number === 1);
    expect(manager.walker.start(world.route('1/1', '1/3'), manager.character)).toBeNull();
    await until(() => /\bn\r\n/.test(seen()));
    return { socket, seen };
  }
  let collected: ReturnType<typeof collect>;
  beforeEach(() => {
    collected = collect();
  });

  /*
   * Todo 03, verbatim in shape: Festus arrived at the Shimmering Pool to dive
   * it, a scorpion opened, and at 39% the escape stepped him back the way he
   * came. A route that has arrived is where the player wanted to be.
   */
  it('stays where a route arrived, and says so once', async () => {
    const { socket, seen } = await walkingToTheLair();
    socket.write('Middle Road\r\nObvious exits: south, north\r\n');
    await until(() => (seen().match(/\bn\r\n/g) ?? []).length === 2);
    socket.write('Rat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.walker.progress.status === 'arrived');

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => collected.notices.some(composes('session.safety.escapeStaying')));
    expect(seen()).not.toMatch(/\bs\r\n/);
    socket.write('[HP=9]:\r\n');
    await until(() => manager!.character.vitals.hp === 9);
    expect(collected.notices.filter(composes('session.safety.escapeStaying'))).toHaveLength(1);
    await until(() => collected.traces.some((trace) => trace.safety.length > 0));
    expect(collected.traces.at(-1)?.safety[0]).toMatchObject({ action: 'retreat', acted: false });
  });

  /* The other half: a route a fight is holding is still going somewhere. */
  it('runs while a route is still under way', async () => {
    const { socket, seen } = await walkingToTheLair();
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.walker.progress.hold === 'fight');
    socket.write('Middle Road\r\nObvious exits: south, north\r\n');
    await until(() => manager!.character.room.number === 2);
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    expect(
      collected.notices.some(composes('session.safety.escapeRetrace', { direction: 's' }))
    ).toBe(true);
  });

  /*
   * The retrace rung answers only for a compass exit. Vaelor climbed `u` out
   * of the sewer into Dark Alley 1/383, whose `d` is `Text: go manhole`, and at
   * 18% the escape sent `d` — *There is no exit in that direction!* — before
   * the next rung ran `w` (2026-09-13, todo 105). The realm knew: a text edge
   * is walked by its own words, so the direction is not an exit there.
   */
  it('does not retrace through a text exit, and takes the next rung at once', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,4\r\nSewer\r\nObvious exits: up\r\n');
    await until(() => manager!.character.room.number === 4);

    manager.send('u\r\n');
    socket.write('Rat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes(RUNNING, { direction: 's' })));
    await until(() => /\bs\r\n/.test(seen()));
    expect(seen()).not.toMatch(/\bd\r\n/);
    expect(notices.some(composes('session.safety.escapeRetrace', { direction: 'd' }))).toBe(false);
  });

  /*
   * The rung under it, and the reason it exists: a retreat that has already run
   * once is standing where the *escape* put it, not where the last recorded
   * move ended, so the newest step no longer answers. The room before it still
   * does, through the realm data.
   */
  it('doubles back onto the trail when the newest step no longer ends here', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping({ cooldownMs: 1000 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    // Walked home to lair: 1/1 → 1/2 → 1/3, both moves confirmed.
    socket.write('Location:            1,1\r\nHaven Hall\r\nObvious exits: north\r\n');
    await until(() => manager!.character.room.number === 1);
    manager.send('n\r\n');
    socket.write('Middle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);
    manager.send('n\r\n');
    socket.write('Rat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);

    /*
     * And now the character is somewhere the trail never recorded arriving at
     * — dragged, teleported, or moved by a step the client did not see land.
     * `wayBackFrom` goes quiet; the middle road is still behind us, and `s`
     * still reaches it.
     */
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes('session.safety.escapeDoublesBack')));
  });

  /* Nothing behind us at all, but the realm knows where the room's exit goes. */
  it('takes an exit the realm can place when there is no trail', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes('session.safety.escapeKnown')));
    await until(() => /\bs\r\n/.test(seen()));
  });

  /*
   * The bottom rung, and it is still an exit: the server printed it. This is
   * the case the old `flee` strategy claimed to cover by asking the realm to
   * choose — except the realm was never asked, because the word was not a
   * command.
   */
  it('takes an exit the room printed when nothing is placed', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nObvious exits: east\r\n');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes('session.safety.escapePrinted')));
    await until(() => /\be\r\n/.test(seen()));
  });

  /*
   * A three-room world the character can be placed in: the lair at 1/3, the
   * road at 1/2 and the haven at 1/1, in a line. The escape steps south onto
   * the road; the haven walk then plans the one step home.
   */
  it('safe-haven steps out, then walks home once the fight is over', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      world: haven(),
      automation: escaping({ strategy: 'safe-haven', safeHavenRoom: 'Haven Hall 1/1' })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    // Auto-combat off for now, so the walk home is a run (todo 129).
    manager.switches.set('combat', false);
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));

    /*
     * The fight ends before the new room prints, which is the order the server
     * has: a walk home planned at `*Combat Off*` would be a route from the lair
     * the character has just left. It waits for the room to change, then plans
     * the one step home from the road.
     */
    socket.write('*Combat Off*\r\n');
    await until(() => !manager!.character.inCombat);
    expect(notices.some(composes('session.safety.retreatPlannedRunning'))).toBe(false);
    expect(notices.some(composes('session.safety.retreatPlanned'))).toBe(false);
    /*
     * The room that answers the step out, resolved the way the client resolves
     * one: by dead reckoning from the lair through the move it just made. No
     * `Location:` line in front of it — the server prints those in a `pro`
     * listing, not ahead of every room, and one here would place the character
     * before the block and leave the reckoning starting from where it landed.
     */
    socket.write('Middle Road\r\nObvious exits: north, south\r\n');
    await until(() => notices.some(composes('session.safety.retreatPlannedRunning')));
    // Two souths: the one that got out, and the one that walks home.
    await until(() => /\bs\r\n[\s\S]*\bs\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.retreatPlannedRunning', { stepCount: 1 }))).toBe(
      true
    );
  });

  /*
   * The walk home ends in a fight (`resumeAfterFight: false`) and nothing else
   * is taking the character anywhere. The journey home is re-armed there, so
   * the character still runs from that fight: the reviewer's find on todo 03.
   * No stub for this half; only the first escape is taken on trust.
   */
  it('still runs from a fight that ends the walk home short', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      world: haven(),
      automation: escaping({
        strategy: 'safe-haven',
        safeHavenRoom: 'Haven Hall 1/1',
        cooldownMs: 1
      })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    socket.write('*Combat Off*\r\n');
    await until(() => !manager!.character.inCombat);
    socket.write('Middle Road\r\nObvious exits: north, south\r\n');
    await until(() => /\bs\r\n[\s\S]*\bs\r\n/.test(seen()));
    vi.restoreAllMocks();

    // Met on the step home, which ends the walk; the step lands anyway.
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.walker.progress.status !== 'walking');
    socket.write('Haven Hall\r\nObvious exits: north\r\n');
    await until(() => manager!.character.room.number === 1);
    socket.write('[HP=9]:\r\n');
    await until(() => /\bs\r\n[\s\S]*\bs\r\n[\s\S]*\bn\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.escapeStaying'))).toBe(false);
  });

  /**
   * The escape must not retrace its own escape.
   *
   * `CharacterTracker.trail` records every confirmed move whoever sent it —
   * which is the whole point of it, and includes the escape's own. So one
   * cooldown after running `s` out of a lair, the newest step on the trail *is*
   * that escape, its reverse is `n`, and the client walks back through the door
   * it just came out of. Out, in, out, in, at cooldown speed, with no
   * `escapeSettleMs` hold to stop it and a 100%-follower monster to guarantee
   * the fight is still there.
   *
   * Two escapes, which is what no other test here runs.
   */
  it('never runs back into a room it has just run out of', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping({ cooldownMs: 1 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    // Out of the lair, southward, and the room that answers it.
    await until(() => /\bs\r\n/.test(seen()));
    socket.write('Middle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);

    /*
     * Still in the fight — the server's own flag outlives an escape by a
     * measured median of 3,493ms — and still hurt, so the escape fires again.
     * `n` is the reverse of the move that got out and it is the one direction
     * that must not be sent; `s` to the haven is the answer.
     */
    socket.write('[HP=9]:\r\n');
    await until(() => /\bs\r\n[\s\S]*\bs\r\n/.test(seen()));
    expect(seen()).not.toMatch(/\bn\r\n/);
    expect(notices.filter(composes(RUNNING))).toHaveLength(2);
  });

  /**
   * And nothing is sent at all once the character is on the ground.
   *
   * `You drop to the ground!` is the server saying every command from here is
   * refused. The client went on proposing — *Retreating ne, the way we came:
   * health at -8%*, sent, refused — because every threshold is a share of
   * maximum and they all keep saying *act, urgently* the further past zero the
   * figure goes (todo 20).
   *
   * The positive control is the first escape: without it an empty wire would
   * pass for the wrong reason.
   */
  it('sends nothing once the character is on the ground', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping({ cooldownMs: 1 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    // Positive control: hurt and standing, the escape fires.
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    const before = seen();

    // And then it goes down. Health past zero, which every threshold reads as
    // *more* urgent, and the realm refusing everything.
    socket.write('You drop to the ground!\r\n');
    await until(() => manager!.character.mortallyWounded);
    socket.write('[HP=-8]:\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));

    expect(seen()).toBe(before);
  });

  /*
   * The same on MajorMUD, which tells the fallen character the room's sentence:
   * bearfather, 2026-09-18, `Soul drops to the ground!` at `[HP=-1/KAI=0]`,
   * then `swan` and `s` sent and refused until the character died.
   */
  it('reads the realm naming this character as it going down', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping({ cooldownMs: 1 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Welcome back, Soul!\r\n');
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    expect(manager!.character.name).toBe('Soul');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    const before = seen();

    socket.write('Soul drops to the ground!\r\n');
    await until(() => manager!.character.mortallyWounded);
    socket.write('[HP=-8]:\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));

    expect(seen()).toBe(before);
  });

  /*
   * The realm's teleport below the retreat (todo 813). The wire it answers:
   * `sys go 1 297` mid-fight lands in `Bank of Godfrey` ~100ms later
   * (`logs/2026-09-04_12-28-42_main.mudcap.jsonl`). The character is on a
   * route, since nothing runs or teleports otherwise (the user, 2026-10-03),
   * and the walked retreat is off, so the tier below it goes.
   */
  const teleporting = () => ({
    ...escaping({ cooldownMs: 1, enabled: false }),
    safety: {
      ...escaping({ cooldownMs: 1, enabled: false }).safety,
      fleeGoto: { enabled: true, belowHealth: 0.2, command: 'sys go 1 297', resume: true }
    }
  });

  it('teleports below its floor when the retreat will not, and reads the landing', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { world: haven(), automation: teleporting() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    socket.write('[HP=15]:\r\n');
    await until(() => /sys go 1 297\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.teleporting', { command: 'sys go 1 297' }))).toBe(
      true
    );
    socket.write('Bank of Godfrey\r\nObvious exits: north, east, closed gate west\r\n');
    await until(() =>
      traces.some((trace) =>
        trace.safety.some((entry) => entry.action === 'teleport' && entry.acted)
      )
    );
  });

  /*
   * yang on the Omniverse BBS, 2026-11-12: following Nito, with no route of
   * its own, at 17% under a 25% floor, refused and dead five seconds later.
   * A follower teleports (the user, 2026-11-12); it still does not run.
   */
  it('teleports a follower that nothing else takes anywhere', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: teleporting() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('You are now following Nito\r\n');
    await until(() => manager!.character.party.following === 'Nito');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    socket.write('[HP=15]:\r\n');
    await until(() => /sys go 1 297\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.teleporting', { command: 'sys go 1 297' }))).toBe(
      true
    );
  });

  it('teleports from nobody lying on the ground', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: teleporting() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('You drop to the ground!\r\n');
    await until(() => manager!.character.mortallyWounded);
    socket.write('[HP=-8]:\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));
    expect(seen()).not.toMatch(/sys go/);

    // Positive control: up again and still under the floor, it goes.
    socket.write('[HP=5]:\r\n');
    await until(() => /sys go 1 297\r\n/.test(seen()));
  });

  /*
   * And the once-a-second tick answers to the same rule as the line (todo
   * 742): it re-asks the rest, the heal, the potion and the cures while the
   * wire is quiet, and on the ground every one of them is a refusal spent.
   * The ticks are observed before the silence is asserted, and the rest that
   * was owed goes out once a status line has the character standing.
   */
  it('proposes nothing on the tick while the character is on the ground', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 }
    });
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: [],
        health: { ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.9 }
      }
    });
    const ticks = vi.spyOn(manager as unknown as { reconsider(): void }, 'reconsider');
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('You drop to the ground!\r\n');
    await until(() => manager!.character.mortallyWounded);
    socket.write('[HP=-8]:\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));

    const from = ticks.mock.calls.length;
    await until(() => ticks.mock.calls.length >= from + 2);
    expect(seen()).not.toMatch(/\brest\r\n/);

    // Up again, and still under the floor: the rest that was owed goes out.
    socket.write('[HP=5]:\r\n');
    await until(() => /\brest\r\n/.test(seen()));
  });

  /*
   * And the blocks the session hands its modules ahead of that gate (todo
   * 760): coins landing beside a character down reached the wire as a `get`
   * the server refuses. The positive control is the same coins once up.
   */
  it('takes nothing off the floor while the character is on the ground', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: [],
        loot: { ...DEFAULT_CONFIG.automation.loot, coins: true }
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('You drop to the ground!\r\n');
    await until(() => manager!.character.mortallyWounded);
    socket.write('[HP=-8]:\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));

    // The prompt behind the coins is the proof they were read while down.
    socket.write('18 gold drop to the ground.\r\n[HP=-7]:\r\n');
    await until(() => manager!.character.vitals.hp === -7);
    socket.write('[HP=5]:\r\n');
    await until(() => !manager!.character.mortallyWounded);
    expect(seen()).not.toMatch(/\bget gold\r\n/);

    socket.write('18 gold drop to the ground.\r\n[HP=5]:\r\n');
    await until(() => /\bget gold\r\n/.test(seen()));
  });

  /**
   * A refused escape is a refusal, not an escape in flight.
   *
   * Everything that could keep a character alive is gated on *is an escape
   * running* — auto-combat, retaliation, the heal, the potion, the cures, the
   * blessings and `mayRest`. Arming that window when nothing was sent would
   * switch all of them off and print *Standing and fighting* while doing it,
   * which is the notice saying the opposite of what the code does.
   */
  it('lets the character rest when it decided it could not run', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...escaping(),
        health: { ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.9 }
      }
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    // A room that named no exit at all, so there is nothing to send.
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes(NOT_RUNNING)));
    await until(() => /\brest\r\n/.test(seen()));
  });

  /*
   * Festus's dead end (todo 00): the room printed `northeast`, and the escape
   * refused it for leading back to the bandit — then said the room named no
   * exit, and that it was standing and fighting with auto-combat off, five
   * times in twenty-five seconds.
   */
  it('names the exit it refused for leading back, says it is not fighting, and says it once', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping({ cooldownMs: 1 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    // Auto-combat off for now: nothing here will end the fight.
    manager.switches.set('combat', false);
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 2);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));

    // Into the dead end, and the fight follows.
    socket.write('Haven Hall\r\nObvious exits: north\r\n');
    await until(() => manager!.character.room.name === 'Haven Hall');
    socket.write('*Combat Engaged*\r\n[HP=9]:\r\n');
    const onlyBack = composes('session.safety.escapeOnlyBack.one', {
      directions: 'north',
      then: t('session.safety.escapeNotFighting')
    });
    await until(() => notices.some(onlyBack));
    // Said on the arrival itself or the prompt after it: the figure is either.
    const refusal = notices.filter(composes(NOT_RUNNING));
    expect(refusal).toHaveLength(1);
    expect(onlyBack(refusal[0] ?? '')).toBe(true);
    expect(refusal[0]!.endsWith(t('session.safety.escapeNotFighting'))).toBe(true);

    // Two more prompts under the floor: nothing said again.
    socket.write('[HP=8]:\r\n');
    await settled(8);
    socket.write('[HP=7]:\r\n');
    await settled(7);
    expect(notices.filter(composes(NOT_RUNNING))).toHaveLength(1);
  });

  /* A haven the realm cannot place is refused out loud, and nothing is walked. */
  it('safe-haven refuses a room it cannot place, and says so', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      world: haven(),
      automation: escaping({ strategy: 'safe-haven', safeHavenRoom: 'Nowhere Hall 9/9' })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    socket.write('*Combat Off*\r\n');
    socket.write('Middle Road\r\nObvious exits: north, south\r\n');
    await until(() => notices.some(composes('session.safety.retreatRefused')));
    // The one step out went; no second step followed it.
    expect(seen().replace(/s\r\n/, '')).not.toMatch(/\b[nsew]\r\n/);
  });
});

/*
 * The order `act()` asks its modules in, each ordering stated as what it
 * changes on the wire (todo 702).
 *
 * Every module there reads the same state and proposes to the one queue, so
 * which is asked first decides what the others are told: an escape armed ahead
 * of the fight is one the fight stands down for, and a rest refused ahead of
 * the sitting down is one never proposed. Each case is a tick in which two of
 * them would act, and what goes out of it. `search` has no case: the chain
 * says nothing depends on where it sits.
 */
describe('the per-line order in act()', () => {
  const resting = (restBelow: number): AutomationConfig['health'] => ({
    ...DEFAULT_CONFIG.automation.health,
    restBelow
  });
  /** Quiet, and resting never, so what reaches the arbiter is what the ordering decided. */
  const automation = (over: Partial<AutomationConfig> = {}): AutomationConfig => ({
    ...quiet,
    health: resting(0),
    ...over
  });
  /** Running away at 30%, held in flight for `cooldownMs`. */
  const running = (cooldownMs = 3000): AutomationConfig['safety'] => ({
    ...DEFAULT_CONFIG.automation.safety,
    retreat: {
      ...DEFAULT_CONFIG.automation.safety.retreat,
      enabled: true,
      belowHealth: 0.3,
      whenOutnumbered: 0,
      cooldownMs
    }
  });
  /** `mend` cast bare under half health, with no mana floor to refuse it. */
  const mending: AutomationConfig['spells'] = {
    ...DEFAULT_CONFIG.automation.spells,
    heal: 'mend',
    healBelow: 0.5,
    healMinMana: 0
  };
  /** Auto-combat on and opening on nothing: the only swing is hitting back. */
  const hittingBack = (
    over: Partial<AutomationConfig['combat']> = {}
  ): AutomationConfig['combat'] => ({
    ...DEFAULT_CONFIG.automation.combat,
    engage: 'none',
    ...over
  });

  /**
   * Every command the arbiter has decided on: what it sent, oldest first, then
   * what it still holds, in the order it will send them. A proposal is on this
   * list the moment it is made, so a module that acted in a tick is seen here
   * however long the pacing gap keeps it off the wire.
   */
  const proposed = (): string[] => [
    ...manager!.automation.sent.map((sent) => sent.command).reverse(),
    ...manager!.automation.queue.pending.map((intent) => intent.command)
  ];

  /*
   * Escape before fight. A character hurt and then hit is the tick where both
   * would act: the blow is the escape's reason and auto-combat's. Asked the
   * other way round, the swing back is queued before `retreating` is true and
   * the client strikes on its way out of the room — or, sent behind the
   * escape, opens a fight in the room it fled into.
   */
  it('in the tick where both would act, the escape goes out and no swing back does', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation({ safety: running(), combat: hittingBack() }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nAlso here: orc rogue.\r\nObvious exits: north, south\r\n');
    // Hurt with nothing swinging yet: neither the escape nor the swing back
    // has a reason, so the blow below is the one tick that gives both one.
    socket.write('[HP=10]:\r\n');
    await settled(10);
    expect(proposed().some((command) => command === 'n' || command.includes('orc rogue'))).toBe(
      false
    );

    socket.write('The orc rogue slashes you for 1 damage!\r\n');
    await until(() => notices.some(composes(RUNNING, { direction: 'n' })));
    // Decided inside the same `act()` as the escape, so already on the list.
    expect(proposed()).toContain('n');
    expect(proposed().filter((command) => command.includes('orc rogue'))).toEqual([]);
    await until(() => /\bn\r\n/.test(seen()));
    expect(seen()).not.toContain('orc rogue');
  });

  // The control for the absence above: the same blow, with no escape
  // configured (retreat ships off), is answered with a swing back.
  it('hits back at that blow when no escape is configured', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: automation({ combat: hittingBack() }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nAlso here: orc rogue.\r\nObvious exits: north, south\r\n');
    socket.write('[HP=10]:\r\n');
    await settled(10);
    socket.write('The orc rogue slashes you for 1 damage!\r\n');
    await until(() => proposed().some((command) => command.includes('orc rogue')));
    expect(proposed()).not.toContain('n');
  });

  /*
   * Nothing after a mortal wound. Every threshold reads a figure past zero as
   * *more* urgent, and the realm refuses every command until the character is
   * up (todo 20). Unlike `sends nothing once the character is on the ground`,
   * no escape is in flight to stand the next one down: this is the first low
   * figure the client sees, and it is the return that keeps it quiet.
   */
  it('sends no escape for the first low figure a character on the ground reports', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation({ safety: running() }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nObvious exits: north, south\r\n');
    socket.write('*Combat Engaged*\r\n[HP=100]:\r\n');
    await until(() => manager!.character.inCombat && manager!.character.vitals.hp === 100);

    socket.write('You drop to the ground!\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));
    socket.write('[HP=-8]:\r\n');
    await settled(-8);

    expect(manager.character.mortallyWounded).toBe(true);
    expect(notices.some((notice) => /Running \w+:|Retreating \w+,/.test(notice))).toBe(false);
    expect(proposed().filter((command) => /^[nsewud]$/.test(command))).toEqual([]);
    expect(seen()).not.toMatch(/\b[nsewud]\r\n/);
  });

  /*
   * Under a timed spell only the walk, the escapes and the quest run act
   * (todo 104): a heal cast in the passage is a round not spent walking out,
   * and the spell is the deadline. The dive fixture is `WorldGraph`'s own —
   * `dive pool` casts *holding breath* over the three Passage rooms.
   */
  it('casts no heal under a timed spell’s passage, and the same figure heals once out', async () => {
    const world = worldOf(
      [
        { m: 1, r: 1, n: 'Pool', x: {}, cmd: [{ say: ['dive pool'], to: '1/2', casts: 512 }] },
        { m: 1, r: 2, n: 'Passage', x: { e: { m: 1, r: 3 } } },
        { m: 1, r: 3, n: 'Passage', x: { e: { m: 1, r: 4 }, w: { m: 1, r: 2 } } },
        {
          m: 1,
          r: 4,
          n: 'Passage',
          x: { u: { m: 1, r: 5, i: 'Cast: pre-681, post-0' }, w: { m: 1, r: 3 } }
        },
        { m: 1, r: 5, n: 'Shore', x: { s: { m: 1, r: 1 } } }
      ],
      {
        v: 43,
        spells: [
          { id: 512, n: 'holding breath', dur: 25, ab: [[151, 513]] },
          {
            id: 513,
            n: 'drowning',
            dur: 5,
            ab: [
              [1, 10],
              [151, 514]
            ]
          },
          { id: 514, n: 'drowned to death', ab: [[1, 9999]] },
          {
            id: 681,
            n: 'stop drowning',
            ab: [
              [153, 512],
              [153, 513]
            ]
          }
        ]
      }
    );
    const { sink, notices } = collect();
    manager = build(sink, { world, automation: automation({ spells: mending }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,2\r\nPassage\r\nObvious exits: east\r\n');
    await until(() =>
      notices.includes(t('session.corridor.entered', { spell: 'holding breath', rooms: 3 }))
    );
    socket.write('[HP=10]:\r\n');
    await settled(10);
    expect(proposed()).not.toContain('mend');
    expect(seen()).not.toContain('mend');

    // Positive control: out of the passage, the figure that was refused heals.
    socket.write('Location:            1,5\r\nShore\r\nObvious exits: south\r\n');
    await until(() => notices.includes(t('session.corridor.left', { spell: 'holding breath' })));
    await until(() => proposed().includes('mend'));
  });

  /*
   * No heal, potion or cure while retreating: a move in flight is the escape,
   * and a cast or a drink queued behind it is spent in whatever room it lands
   * in, a round after it was wanted. Held, not dropped — the window lapsing
   * is the positive control, and the same figure is cast and drunk then.
   */
  it('casts no heal and drinks no potion in the tick an escape goes out, and does once it has lapsed', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: automation({
        safety: running(1000),
        spells: mending,
        health: {
          ...resting(0),
          potions: [{ name: 'healing potion', when: 'hp', below: 0.5, verb: 'drink' }]
        }
      })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nObvious exits: north, south\r\n');
    socket.write(
      'You are carrying healing potion.\r\n' +
        'Wealth: 0 copper farthings\r\n' +
        'Encumbrance: 10/4128 - None [0%]\r\n' +
        '[HP=100]:\r\n'
    );
    await until(() =>
      manager!.character.inventory.items.some((item) => item.name === 'healing potion')
    );
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(composes(RUNNING, { direction: 'n' })));
    const healing = (command: string): boolean =>
      command === 'mend' || command.startsWith('drink ');
    expect(proposed().filter(healing)).toEqual([]);
    await until(() => /\bn\r\n/.test(seen()));
    expect(seen()).not.toMatch(/\bmend\r\n|\bdrink /);

    // The window lapses at `cooldownMs`, and with the wire silent it is the
    // once-a-second re-decision that notices: up to two seconds.
    await until(
      () => proposed().includes('mend') && proposed().includes('drink healing potion'),
      5000
    );
  }, 15_000);

  /*
   * A refused teleport stands nothing down (todo 813). A player's `sys` is
   * answered `Your command had no effect.` in ~90ms (`probe:goto`), and the
   * heal it held while the teleport was in flight is free at once, well inside
   * the retreat's `cooldownMs` the sent clock would otherwise have run for.
   */
  it('frees the heal the moment the realm refuses the teleport', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: automation({
        safety: {
          ...DEFAULT_CONFIG.automation.safety,
          fleeGoto: { enabled: true, belowHealth: 0.2, command: 'sys go 1 297', resume: true }
        },
        spells: mending
      })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nObvious exits: north, south\r\n');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => /sys go 1 297\r\n/.test(seen()));
    // Positive control: in flight, the heal is stood down.
    expect(proposed()).not.toContain('mend');

    socket.write('sys go 1 297\r\nYour command had no effect.\r\n[HP=10]:\r\n');
    await until(() => proposed().includes('mend'), 1000);
    expect(DEFAULT_CONFIG.automation.safety.retreat.cooldownMs).toBeGreaterThan(1000);
  });

  /*
   * The heal on the chunk's last line. The server writes a round as one chunk
   * and repaints the prompt after every blow, so the first prompt in it holds
   * part of the round (Rayzor, 2026-11-16: `mahe` sent for 11 hp missing at
   * 159, in a chunk that ended at 125). A figure that dips and is back by the
   * end of the chunk casts nothing; the same dip ending a chunk casts.
   */
  it('casts no heal on a prompt in the middle of a chunk, and casts on the one that ends it', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: automation({ spells: mending }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(`[HP=40]:${PROMPT_REPAINT}You feel better.\r\n[HP=90]:`);
    await settled(90);
    expect(proposed()).not.toContain('mend');
    expect(seen()).not.toContain('mend');

    // Positive control: the same figure, the last in its chunk, is healed.
    socket.write(`${PROMPT_REPAINT}[HP=60]:${PROMPT_REPAINT}The rat bites you!\r\n[HP=40]:`);
    await until(() => proposed().includes('mend'));
  });

  /*
   * And a heal put off is still owed when the chunk's last line changes
   * nothing: a sentence the client reads no fact from, with no prompt behind
   * it. The once-a-second tick is set a minute out, so what casts here is the
   * end of the chunk.
   */
  it('casts the heal a chunk put off when its last line says nothing new', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 60_000 }
    });
    const { sink } = collect();
    manager = build(sink, { automation: automation({ spells: mending }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(`[HP=40]:${PROMPT_REPAINT}A cold wind blows through.\r\n`);
    await until(() => proposed().includes('mend'));
  });

  /*
   * Stealth before rest. `hide` clears `Resting` for every class without
   * `ShadowHome` (`HideCommand.cs:20`), so a hide sent after the rest stands
   * a hurt character back up; sent first, the rest is the command left
   * standing, and a class with `ShadowHome` keeps both.
   */
  it('in the tick where both would act, hides before it sits down', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: automation({
        combat: hittingBack({ opener: 'bs', hideForOpener: true }),
        health: resting(0.5)
      })
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Quiet Ledge\r\nObvious exits: south\r\n');
    // The first status line is the first tick either may act in: it is what
    // puts the character in the realm, seen, and hurt all at once.
    socket.write('[HP=20]:\r\n');

    await until(() => /\bhide\r\n/.test(seen()) && /\brest\r\n/.test(seen()));
    expect(seen().indexOf('hide\r\n')).toBeLessThan(seen().indexOf('rest\r\n'));
  });

  /*
   * Where to rest before whether (todo 08). A room that makes monsters on a
   * five-minute clock is not a resting place while the room next door can be
   * looked into; asked the other way round, the rest is already queued by
   * the time `RestAway` refuses it.
   */
  it('in a lair with a quiet room next door, looks into it and does not sit down', async () => {
    const world = worldOf(
      [
        { m: 1, r: 1, n: 'Troll Den', x: { s: { m: 1, r: 2 } }, lair: '(Max 2): 7,', dl: 5 },
        { m: 1, r: 2, n: 'Quiet Ledge', x: { n: { m: 1, r: 1 } } }
      ],
      { v: 43 }
    );
    const { sink } = collect();
    manager = build(sink, { world, automation: automation({ health: resting(0.5) }) });
    // Stepping out is moving, which only a character the client takes somewhere does.
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,1\r\nTroll Den\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 1);
    socket.write('[HP=20]:\r\n');

    await until(() => /\bl s\r\n/.test(seen()));
    expect(proposed()).not.toContain('rest');
    expect(seen()).not.toMatch(/\brest\r\n/);
  });
});

/*
 * An escape *holds* the lap, and then the character is finally allowed to sit
 * down.
 *
 * Diagnosed from the user's own capture
 * (`logs/2026-09-02_09-58-25_festus.mudcap.jsonl`). The escape sent `e` out of
 * a room with a cave worm in it; two seconds after `*Combat Off*` the loop
 * planned its next leg and sent `w` — straight back in. Three round trips, 51
 * HP down to 15, and what ended it was the player typing a direction by hand.
 *
 * And the resting is the other half of the same fault. `mayRest` refuses while
 * a loop is *marching*, so the two seconds between the fight ending and the
 * loop walking off again were the whole window the character had to sit down
 * in — and it spent every one of them under the resting floor, marching.
 *
 * That was first answered by *stopping* the loop, which fixed the corridor and
 * broke the lap: observed on festus the same day, the escape and the rest were
 * both right and then the character simply stood in the corridor for good. A
 * lap ends when the player stops it, when the character dies, or when its
 * stops fail wholesale — never because automation worked. So it is a hold, and
 * a hold that lets go when the reason for it is over.
 */
describe('the lap after an escape', () => {
  const escaping = (): AutomationConfig => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: [],
    health: {
      ...DEFAULT_CONFIG.automation.health,
      // The floor the character is under for the whole of this test, and the
      // ceiling that keeps it sitting until it is well again.
      restBelow: 0.7,
      restTo: 0.75
    },
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      retreat: {
        ...DEFAULT_CONFIG.automation.safety.retreat,
        enabled: true,
        belowHealth: 0.5,
        // The window an escape has to work in. Short, because what is being
        // asserted after it is the *rest*, which waits for the escape to be
        // over.
        cooldownMs: 1,
        strategy: 'step-back'
      }
    }
  });

  /** Into the realm, placed, with a maximum known and a one-stop loop running. */
  async function looping(socket: net.Socket): Promise<void> {
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // The maximum, so a fraction exists at all — an unknown one runs from
    // nothing and rests nothing.
    socket.write('Health: 100/100 [100%]\r\n');
    await until(() => manager!.character.vitals.hpMax === 100);
    /*
     * And a room with exits in it, because the escape sends a **direction** and
     * a direction has to come from somewhere. The room block first and the
     * coordinates after: `user-profile` merges into the room on record, so the
     * exits survive it, where a room block arriving second on a session with no
     * realm would take the placement away again.
     */
    socket.write('Home\r\nObvious exits: north, south\r\n');
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    expect(
      manager!.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager!.character)
    ).toBeNull();
    expect(manager!.loops.progress.status).toBe('running');
  }

  it('holds the loop, whichever way out was taken, and never ends it', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: escaping() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await looping(socket);

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=40/MA=50]:' + PROMPT_REPAINT);
    // The move goes out mid-fight, so `fight` is the hold the card shows
    // first; `retreated` is what is left of it once the fight is over.
    await until(() => manager!.loops.progress.hold === 'fight');
    socket.write('*Combat Off*\r\n[HP=40/MA=50]:' + PROMPT_REPAINT);
    /*
     * Two holds stand now and the card shows one word. Under the 0.7 floor
     * `health` outranks `retreated`: it is the reason that will still be true
     * longest. (Until todo 106 the runner here held the *default* floor,
     * 0.35, so 40% was not hurt and this read `retreated` — a session built
     * with a config and never configured.) The escape's own hold is what is
     * left once the health is back, which is the positive control below.
     */
    await until(() => manager!.loops.progress.hold === 'health');
    socket.write('[HP=80/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.loops.progress.hold === 'retreated');
    // Still the same lap, on the same stop: running away is not one of the
    // three things that end one.
    expect(manager.loops.progress).toMatchObject({ status: 'running', name: 'lap', stop: 1 });
  });

  /*
   * And the point of holding it: `mayRest` refuses while a loop is running
   * without a hold, so until the loop holds the character cannot sit down
   * however far under `restBelow` it is.
   */
  it('and then rests, which a marching loop had been forbidding', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: escaping() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const seen = (): string => Buffer.concat(chunks).toString('latin1');
    await looping(socket);

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=40/MA=50]:' + PROMPT_REPAINT);
    await until(() => /\bn\r\n/.test(seen()));
    // The fight ends and the escape lands — a room the move was not sent
    // from. Until it lands nothing rests in the room the character just tried
    // to leave (todo 06); until the fight ends, a hurt character runs again.
    socket.write('*Combat Off*\r\n');
    socket.write('Rat Warren\r\nObvious exits: south\r\n');
    // 40 of 100 is under the resting floor.
    socket.write('[HP=40/MA=50]:' + PROMPT_REPAINT);
    await until(() => /\brest\b/.test(seen()));
  });
});

/*
 * A death is a teleport, and the realm chooses the destination.
 *
 * Everything that was on its way somewhere was planned from a room the
 * character is no longer in, several maps away — so carrying on with any of it
 * walks a one-life-lighter character back towards whatever killed it. Nothing
 * here is a setting: the loop is stopped, not unconfigured.
 */
describe('a death stops everything that was going somewhere', () => {
  /*
   * Without this the loop does not merely continue — it books the walk the
   * death ended as a *failed leg*, skips the stop it could not reach, and
   * plans the next one out of the temple, with nothing on screen saying a
   * death was what happened.
   */
  it('stops a running loop, and says the death was why', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // The one exact statement of position this server makes, so a stop can be
    // held without realm data.
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    expect(
      manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character)
    ).toBeNull();
    expect(manager.loops.progress.status).toBe('running');

    socket.write('You have been killed!\r\n');
    await until(() => manager!.loops.progress.status === 'stopped');
    expect(manager.loops.progress.reason).toBe(t('session.loop.stoppedDied'));
  });

  /*
   * A lap already stopped is left stopped, with its place: a stop keeps what it
   * stopped, and a death does not make that a lie. What it must not do is walk
   * — the character is in a temple nobody chose, and the only thing that walks
   * it out is somebody pressing play, which asks first because the temple is a
   * long way from the lap (`startMoving`).
   */
  it('leaves a lap that was already stopped stopped, and walks nothing', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    manager.stopMoving();
    expect(manager.loops.progress).toMatchObject({ status: 'stopped', name: 'lap' });

    /*
     * The temple placing the character is the positive control: the death line
     * demonstrably went through the parser and the room after it landed, so
     * the lap standing untouched a moment later is a decision rather than a
     * test that got there first.
     */
    socket.write('You have been killed!\r\n');
    socket.write('Location: 1,2999\r\n[HP=10/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2999);
    expect(manager.loops.progress).toMatchObject({ status: 'stopped', name: 'lap' });
    expect(manager.walker.progress.status).not.toBe('walking');
  });

  /*
   * A `safe-haven` retreat is armed by the escape and spent when the fight ends
   * — and a death *is* the fight ending. Without this the first status line
   * after the temple plans a route to a haven chosen for a fight that is over,
   * which is the client walking a dead character's replacement out of the one
   * room it is safe in.
   */
  it('drops an armed safe-haven retreat, out loud', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      world: haven(),
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: [],
        safety: {
          ...DEFAULT_CONFIG.automation.safety,
          retreat: {
            ...DEFAULT_CONFIG.automation.safety.retreat,
            enabled: true,
            belowHealth: 0.3,
            cooldownMs: 3000,
            strategy: 'safe-haven',
            safeHavenRoom: 'Haven Hall 1/1'
          }
        }
      }
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const seen = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    // The step out goes, which is what arms the retreat: the assertion below is
    // about a retreat that genuinely existed to be dropped.
    await until(() => /\bs\r\n/.test(seen()));

    socket.write('You have been killed!\r\n');
    await until(() => notices.some(composes('session.safety.retreatDropped')));

    /*
     * And the room the realm moved the character into resolves without the
     * retreat waking up. Asserted after the refusal has been *observed*, so
     * this is the absence of a decision rather than the absence of a chance to
     * make one.
     */
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);
    expect(notices.some(composes('session.safety.retreatPlannedRunning'))).toBe(false);
    expect(notices.some(composes('session.safety.retreatPlanned'))).toBe(false);
    // The one step out went; nothing followed it.
    expect(seen().replace(/s\r\n/, '')).not.toMatch(/\b[nsew]\r\n/);
  });
});

/*
 * Two characters on one realm, in one client. What one sees somebody wearing
 * is what the other's flyout shows — live, with no restart and no second look.
 */
/*
 * The walk's own nudge, end to end through the real arbiter.
 *
 * `Walker` answers a step that has gone unanswered for a second with a bare
 * Enter, and the server then answers the step and the nudge together — two
 * identical room blocks in one packet. The client read the second as the
 * arrival of the step it had just sent off the first, so it ran a room ahead
 * of the character for the rest of the lap (`2026-09-02_18-07-07_festus`,
 * t=4862445: `e` twice inside three milliseconds, then a fight opened out of a
 * room the character was already leaving).
 *
 * **This test exists because the unit tests could not see it.** An empty line
 * is deliberately not a command, so `SessionManager` skips all three observers
 * for one — which meant the expectation the fix adds was never filed by
 * anything the client actually does, and a harness of its own that called the
 * tracker directly passed anyway. That is `CLAUDE.md`'s "do not let a test
 * harness do something the client should be doing", and the only cure is
 * driving the real session.
 */
describe('the walk’s own nudge, in a corridor of namesakes', () => {
  /* Four rooms of one name, each printing exits the next also has — the sewer,
     where nothing in a room block can say whether it is a reprint. */
  const corridor = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-nudge-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Sewer Tunnel', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Sewer Tunnel', x: { n: { m: 1, r: 3 }, s: { m: 1, r: 1 } } },
      { m: 1, r: 3, n: 'Sewer Tunnel', x: { n: { m: 1, r: 4 }, s: { m: 1, r: 2 } } },
      { m: 1, r: 4, n: 'Sewer Tunnel', x: { s: { m: 1, r: 3 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: 4, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /*
   * The three silences are **load-bearing, not tidiness**: the control below
   * asserts the exact bytes that followed the step, and the idle keep-alive,
   * the entry probe and the rules all send through the same arbiter. Turning
   * one on to test something adjacent will read as a nudge regression.
   */
  const MIDDLE = 'Sewer Tunnel\r\nObvious exits: north, south\r\n';

  it('does not let the reprint it asked for answer the step behind it', async () => {
    const world = corridor();
    const { sink } = collect();
    manager = build(sink, { world, automation: quiet });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write('[HP=34]:' + PROMPT_REPAINT);
    socket.write('Location:            1,4\r\nSewer Tunnel\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 4);

    const route = world.route('1/4', '1/1');
    expect(route.steps).toHaveLength(3);
    expect(manager!.walker.start(route, manager!.character)).toBeNull();

    // The first step goes out and the server says nothing, so the walk nudges.
    await until(() => wire().includes('s\r\n'));
    const afterStep = wire().length;
    await until(() => wire().length > afterStep, 4000);
    // The positive control: the bare Enter really did reach the wire, so what
    // follows is a test of how its answer is read rather than of a nudge that
    // never fired.
    expect(wire().slice(afterStep)).toBe('\r\n');

    // And the server answers both at once: the arrival, then the reprint.
    socket.write(MIDDLE);
    await until(() => manager!.character.room.number === 3);
    // Which confirms the step, so the walk sends the next one.
    await until(() => wire().split('s\r\n').length === 3);

    /*
     * The nudge's reprint, identical to the block before it — and a changed
     * status line behind it, because the whole claim here is that the reprint
     * changes *nothing*. The server writes in order, so waiting for the health
     * to move is what proves the reprint was read before the assertion; a
     * fixed sleep would pass just as well against a client that never framed
     * either.
     */
    socket.write(MIDDLE);
    socket.write('[HP=33]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 33);

    /*
     * Standing where the arrival put it. Before this, the reprint answered the
     * step and the client moved itself to 1/2 with nothing on the wire having
     * said so — and every command it sent from then on was aimed a room ahead
     * of the character.
     */
    expect(manager!.character.room.number).toBe(3);
    expect(manager!.walker.progress.status).toBe('walking');
    /*
     * And the half the room number alone does not cover: the walk did not
     * *confirm* a second arrival, so it did not send a third step. That is the
     * reported symptom in its own terms — `e` twice inside three milliseconds
     * — and asserting it here also rules out the client having reached 1/3 by
     * some route other than the one under test.
     */
    expect(wire().split('s\r\n')).toHaveLength(3);
  });

  /*
   * The same interleaving, with the player's own Enter instead of the walker's
   * nudge — and it is the *likelier* one, because somebody watching a walk
   * stall for a second is exactly the person who presses Return. Two call
   * sites file the re-read (`SessionManager`'s arbiter and its committed-line
   * path) and deleting either must fail something; before this test, deleting
   * the player's half broke nothing in 1,520 tests.
   */
  it('files the player’s own bare Enter the same way', async () => {
    const world = corridor();
    const { sink } = collect();
    manager = build(sink, { world, automation: quiet });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write('[HP=34]:' + PROMPT_REPAINT);
    socket.write('Location:            1,4\r\nSewer Tunnel\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 4);

    const route = world.route('1/4', '1/1');
    expect(manager!.walker.start(route, manager!.character)).toBeNull();
    await until(() => wire().includes('s\r\n'));

    // The player presses Return while the step is still out.
    manager!.send('\r');
    await until(() => wire().includes('s\r\n\r\n'));

    // The step's arrival, which confirms it and releases the next step — waited
    // for, because a reprint that lands before the walk has sent that step
    // finds an empty queue and cannot answer anything, which is a test that
    // passes whatever the client does.
    socket.write(MIDDLE);
    await until(() => manager!.character.room.number === 3);
    await until(() => wire().split('s\r\n').length === 3);

    // And then the answer to the Enter.
    socket.write(MIDDLE);
    socket.write('[HP=33]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 33);

    expect(manager!.character.room.number).toBe(3);
  });
});

/*
 * Typing is not taking the wheel.
 *
 * A walk and a loop stand down when the *player* moves the character — two
 * drivers with one wheel — and for as long as that fired on any committed
 * command, checking a stat sheet mid-lap ended the lap. Captured from the
 * user's own console, 2026-08-31: `st` during a fight, and
 * `Loop stopped: Manually stopped`.
 */
describe('typing while a route is being walked', () => {
  /** Three rooms in a line: 1/3 north end, 1/2 middle, 1/1 south end. */
  const line = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-typing-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'South End', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Middle Road', x: { s: { m: 1, r: 1 }, n: { m: 1, r: 3 } } },
      { m: 1, r: 3, n: 'North End', x: { s: { m: 1, r: 2 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: 4, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** In the realm at the north end, with a reader for what reached the wire. */
  async function atTheNorthEnd(automation: AutomationConfig = quiet): Promise<{
    socket: net.Socket;
    world: WorldGraph;
    wire: () => string;
  }> {
    const world = line();
    const { sink } = collect();
    manager = build(sink, { world, automation });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('[HP=34]:' + PROMPT_REPAINT);
    socket.write('Location:            1,3\r\nNorth End\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    return { socket, world, wire: () => Buffer.concat(chunks).toString('latin1') };
  }

  /** ...and walking the two steps south from it. */
  function walkSouth(world: WorldGraph): void {
    const route = world.route('1/3', '1/1');
    expect(route.steps).toHaveLength(2);
    expect(manager!.walker.start(route, manager!.character)).toBeNull();
    expect(manager!.walker.progress.status).toBe('walking');
  }

  it('keeps walking when the player types something that is not a move', async () => {
    const { world, wire } = await atTheNorthEnd();
    walkSouth(world);
    manager!.send('st\r');
    /*
     * The command really was committed and really did reach the wire — the
     * positive control, without which a walk that is still walking could be
     * one this test never reached.
     */
    await until(() => wire().includes('st\r\n'));
    expect(manager!.walker.progress.status).toBe('walking');
  });

  /* The one case that does stand it down: the move landed. */
  it('stops when the player’s own direction lands them somewhere else', async () => {
    const { socket, world } = await atTheNorthEnd();
    walkSouth(world);
    manager!.send('s\r');
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: south, north\r\n');
    await until(() => manager!.walker.progress.status !== 'walking');
    expect(manager!.walker.progress.reason).toBe(t('automation.walk.reasonPlayerTookOver'));
  });

  /*
   * The end-to-end of `Holds.holdForFight` and the `replan` this session
   * answers it with. The unit tests prove the walker holds and asks; this is
   * the one that proves somebody is listening — a route that asks for a plan
   * nothing answers stops as off-path, which is the old behaviour wearing a
   * new reason.
   *
   * The reported shape exactly (`logs/2026-09-02_16-54-23_festus.mudcap.jsonl`
   * scaled to three rooms): walking, a monster, a fight, and then a client
   * that sent nothing at all until a person pressed Enter.
   */
  it('waits a fight out and then walks on, from wherever the fight left it', async () => {
    // Auto-combat on: a route holds only for a fight something is fighting.
    const { socket, world } = await atTheNorthEnd(quiet);
    walkSouth(world);
    await until(() => manager!.walker.progress.status === 'walking');

    // Something wandered in and opened on the character mid-step.
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.walker.progress.hold === 'fight');
    // Held, not ended: the destination and the journey both survive it.
    expect(manager!.walker.progress.status).toBe('walking');
    expect(manager!.walker.progress.destination).toBe('South End');

    /*
     * The step the fight interrupted landed after all, so the fight is being
     * fought a room further on than the route was drawn from. Written as the
     * server writes an arrival — no `Location:` line, which is the `rm` answer
     * and not what a move produces — because the arriving room is also what
     * answers the move this walk has outstanding, and the resume deliberately
     * refuses to plan while one is.
     */
    socket.write('Middle Road\r\nObvious exits: south, north\r\n');
    await until(() => manager!.character.room.number === 2);
    expect(manager!.walker.progress.hold).toBe('fight');

    socket.write('*Combat Off*\r\n');
    socket.write('[HP=34]:' + PROMPT_REPAINT);

    // Planned again from 1/2 rather than resumed from 1/3, and walking.
    await until(() => manager!.walker.progress.hold === null);
    expect(manager!.walker.progress.status).toBe('walking');
    expect(manager!.walker.progress.total).toBe(1);
    expect(manager!.walker.progress.destination).toBe('South End');
  });

  /*
   * A direction the realm refuses moves nobody, so it must not be left armed
   * to be answered by somebody else's arrival. Without the disarm the walk
   * below — started afterwards, and confirming its own first step — stopped
   * blaming a player who had walked into a wall a moment earlier.
   */
  it('does not blame the player for a walk step after their direction hit a wall', async () => {
    const { socket, world } = await atTheNorthEnd();
    manager!.send('e\r');
    socket.write('There is no exit in that direction!\r\n');
    socket.write('[HP=33]:' + PROMPT_REPAINT);
    await settled(33);

    walkSouth(world);
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: south, north\r\n');
    // The first of two steps confirmed, and the walk carries on to the second.
    await until(() => manager!.walker.progress.done === 1);
    expect(manager!.walker.progress.status).toBe('walking');
  });
});

/*
 * Walking out to the character menu is a character *leaving*, and what comes
 * back through that menu may be somebody else — a reroll, or another
 * character on the same account. Found the expensive way (2026-08-31): a
 * character was rerolled and renamed, walked back in, and every card went on
 * naming the one before it, because nothing was forgotten and the realm-entry
 * probe had already fired for the connection and would not fire again.
 */
describe('leaving the realm for the menu', () => {
  const probing: AutomationConfig = {
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: ['st'],
    rules: []
  };

  async function inAndOut(): Promise<{ socket: net.Socket; wire: () => string }> {
    const { sink } = collect();
    manager = build(sink, { automation: probing });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write('Welcome back, Claude!\r\n');
    socket.write('[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    await until(() => wire().includes('st\r\n'));
    expect(manager!.character.name).toBe('Claude');
    return { socket, wire };
  }

  it('forgets the character and asks again on the way back in', async () => {
    const { socket, wire } = await inAndOut();
    const before = wire().split('st\r\n').length - 1;

    // Out to the menu, the way the server actually reports it.
    socket.write('You will exit after a period of silent meditation.\r\n');
    socket.write('[PARADIGM]:');
    await until(() => manager!.character.phase !== 'in-game');
    expect(manager!.character.name).toBeNull();

    // And back in as somebody else. The entry probe fires a second time,
    // which is what puts the new name on the card.
    socket.write('[HP=40]:' + PROMPT_REPAINT);
    await until(() => wire().split('st\r\n').length - 1 > before);
  });

  it('says so, once', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: probing });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('You will exit after a period of silent meditation.\r\n');
    socket.write('[PARADIGM]:');
    await until(() => notices.some((notice) => notice === t('session.realm.left')));
    expect(notices.filter((notice) => notice === t('session.realm.left'))).toHaveLength(1);
  });
});

describe('what the realm knows about a player, between characters', () => {
  it('shows one character what another saw somebody wearing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-players-'));
    const book = new PlayerBook({ file: path.join(dir, 'players.json'), saveDelayMs: 0 });
    const vaelor = collect();
    const rand = collect();
    const pushed: PlayerRegistry[] = [];
    rand.sink.players = (registry) => pushed.push(registry);

    manager = build(vaelor.sink, { players: book.forRealm('test:1') });
    const other = build(rand.sink, { players: book.forRealm('test:1') });
    try {
      await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
      await other.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
      const socket = await client(0);
      socket.write(
        [
          '[ Soul Guardian ](Valor)',
          'He is equipped with:',
          '',
          'silk gloves                    (Hands)',
          '[HP=334/KAI=27]:',
          ''
        ].join('\r\n')
      );

      await until(() => other.players['soul']?.equipment != null);
      expect(other.players['soul']).toMatchObject({
        equipment: [{ name: 'silk gloves', slot: 'Hands' }],
        gang: 'Valor',
        // The book says what Soul wears, not whether Rand has seen them.
        online: false
      });
      // And the window with Rand's tab was told.
      expect(pushed.at(-1)?.['soul']?.equipment).toEqual([{ name: 'silk gloves', slot: 'Hands' }]);

      // Written down, so a restart starts from it.
      book.flush();
      const written = JSON.parse(fs.readFileSync(path.join(dir, 'players.json'), 'utf8')) as {
        realms: Record<string, Record<string, { equipment: unknown }>>;
      };
      expect(written.realms['test-1']?.['soul']?.equipment).toEqual([
        { name: 'silk gloves', slot: 'Hands' }
      ]);
    } finally {
      other.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the registry, pushed on its own', () => {
  /*
   * Todo 730: the registry left `Push.character`. Somebody else speaking moves
   * it and nothing about this character, so it is pushed and the character is
   * not. The registry's push is the positive control; both happen in one `act`.
   */
  it('pushes the registry and not the character when only the registry moved', async () => {
    const { sink } = collect();
    const characters: CharacterState[] = [];
    const registries: PlayerRegistry[] = [];
    sink.character = (state) => characters.push(state);
    sink.players = (registry) => registries.push(registry);
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    const [characterPushes, registryPushes] = [characters.length, registries.length];
    socket.write('Soul gossips: anyone selling a rope?\r\n');
    await until(() => registries.length > registryPushes);
    expect(registries.at(-1)?.['soul']?.online).toBe(true);
    expect(registries.at(-1)).toBe(manager.players);
    expect(characters).toHaveLength(characterPushes);
  });
});

/*
 * `@abil` is answered off the `abil` list its own ask brought back. The answer
 * is composed after the tracker has applied that list; composed before it,
 * Brakkle answered nothing until a second `abil`, and then gave the first
 * one's figures (Rayzor, 2026-11-08).
 */
describe('@abil answered off the list it asked for', () => {
  const listing = (ac: number): string =>
    [
      'Race',
      `AC(2)                      ${ac}`,
      '',
      'GrantedAbilities',
      '',
      '[HP=100/MA=50]:',
      ''
    ].join('\r\n');

  it('answers with the figures of the list that followed the ask', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...quiet,
        // The session's own abil would be on the wire before the one this asks for.
        asks: { ...quiet.asks, abilities: false },
        remotes: {
          ...DEFAULT_CONFIG.automation.remotes,
          enabled: true,
          gangpath: false,
          autoJoin: false,
          gang: [],
          party: [],
          players: {
            soul: {
              allow: ['abil'],
              deny: [],
              allowAll: false,
              autoInvite: false,
              ...NO_PEER_GRANT
            }
          }
        }
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const written = wire(socket);
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // A list from before the ask, which the answer must not use.
    socket.write(listing(50));
    await until(() => manager!.character.abilities?.sums[2] === 50);

    socket.write('Soul telepaths: @abil 2\r\n');
    await until(() => /(^|\n)abil\r/.test(written()));
    socket.write(listing(60));
    await until(() => written().includes('/Soul {'));
    expect(written()).toContain('/Soul {AC(2) - 60}');
  });
});

describe('a follower pacing the loop', () => {
  /** A manager whose remotes answer Soul and Yang the pacing pair. */
  function pacedManager(sink: SessionSink): SessionManager {
    return build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        remotes: {
          ...DEFAULT_CONFIG.automation.remotes,
          enabled: true,
          gangpath: false,
          autoJoin: false,
          gang: [],
          // Named rather than left to the shipped party list: this case is about
          // the pacing pair reaching the loop, not about who was granted it.
          party: [],
          players: {
            soul: {
              allow: ['wait', 'ok'],
              deny: [],
              allowAll: false,
              autoInvite: false,
              ...NO_PEER_GRANT
            },
            yang: {
              allow: ['wait', 'ok'],
              deny: [],
              allowAll: false,
              autoInvite: false,
              ...NO_PEER_GRANT
            }
          }
        }
      }
    });
  }

  /** Into the realm, placed, and running a one-stop loop held where it stands. */
  async function looping(socket: net.Socket): Promise<void> {
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // The one exact statement of position this server makes, so the loop can
    // hold a stop the character is already standing in without realm data.
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    expect(
      manager!.loops.start({ name: 'pace', stops: [{ room: 'Home 1/2140' }] }, manager!.character)
    ).toBeNull();
    expect(manager!.loops.progress.status).toBe('running');
  }

  /*
   * `@wait` used to end the lap — the `@ok` callback read `if (ready)
   * return;` — so one fallen-behind follower ended it for good and the leader
   * stood at a stop until somebody noticed. It is a stop and a resume now,
   * and a stop keeps the lap's place; the resume waits for the last of several
   * waiting followers, because the loop walks away from whoever is behind.
   */
  it('stops on @wait and resumes when the last waiting follower says @ok', async () => {
    const { sink } = collect();
    manager = pacedManager(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await looping(socket);

    socket.write('Soul telepaths: @wait\r\n');
    await until(() => manager!.loops.progress.status === 'stopped');
    socket.write('Yang telepaths: @wait\r\n');

    // The first @ok is not enough: Yang is still catching up. The stop has
    // been observed, so the absence a moment later is a real decision.
    socket.write('Soul telepaths: @ok\r\n');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(manager.loops.progress.status).toBe('stopped');

    socket.write('Yang telepaths: @ok\r\n');
    await until(() => manager!.loops.progress.status === 'running');
  });

  /*
   * `@ok` may only resume what `@wait` stopped. A stop the player chose from
   * the Navigation card is theirs to end, and a follower's `@ok` walking a
   * hand-stopped loop away would be somebody else's typing moving this
   * character.
   */
  it('leaves a stop the player chose alone', async () => {
    const { sink, notices } = collect();
    manager = pacedManager(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await looping(socket);

    // The player stops from the card (the IPC handler's own call)...
    manager.stopMoving();
    expect(manager.loops.progress.status).toBe('stopped');

    // ...and a follower's @ok is read, reported, and resumes nothing. The
    // follower-ready notice is the positive control: the line demonstrably
    // reached the remotes, and the stop still stood.
    const said = notices.length;
    socket.write('Soul telepaths: @ok\r\n');
    await until(() => notices.length > said);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(manager.loops.progress.status).toBe('stopped');
  });

  /*
   * A death spends the claim, and it says so.
   *
   * Folding `pause` into `stop` made this the one path that still meant "ended
   * for good": `stopGoingAnywhere` skipped a lap that was not running, so
   * nothing published, so `pausedForFollowers` was never cleared — and a
   * follower's `@ok` then walked the character out of the temple past both
   * guards and past the wander check, which `startMoving` owns and
   * `LoopRunner.resume` does not.
   */
  it('spends the wait claim on a death, and restates why the lap is not moving', async () => {
    const { sink, notices } = collect();
    manager = pacedManager(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await looping(socket);

    socket.write('Soul telepaths: @wait\r\n');
    await until(() => manager!.loops.progress.status === 'stopped');

    socket.write('You have been killed!\r\n');
    socket.write('Location: 1,2999\r\n[HP=10/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2999);
    // The card's one sentence about the lap is about the death, not about a
    // follower who asked the party to wait ten minutes ago.
    expect(manager.loops.progress.reason).toBe(t('session.loop.stoppedDied'));

    const said = notices.length;
    socket.write('Soul telepaths: @ok\r\n');
    await until(() => notices.length > said);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(manager.loops.progress.status).toBe('stopped');
    expect(manager.walker.progress.status).not.toBe('walking');
  });
});

/*
 * The reaction to a player opening on this character — MegaMUD's NotifyGang,
 * from the evidence the client already reads: `<Name> moves to attack you!`
 * puts the attacker in `attackers` and starts the five-minute clock, and the
 * pvp block is what acts on the same moment. The roster is what makes Vaelor
 * a player rather than a monster's realm-data name.
 */
describe('a player opening on this character', () => {
  const pvpConfig = (over: Partial<(typeof DEFAULT_CONFIG)['automation']['safety']['pvp']> = {}) =>
    ({
      ...DEFAULT_CONFIG.automation,
      enabled: true,
      idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
      onEnterRealm: [],
      rules: [],
      safety: {
        ...DEFAULT_CONFIG.automation.safety,
        pvp: { notifyGang: false, action: 'none' as const, ...over }
      }
    }) as AutomationConfig;

  async function attacked(socket: net.Socket): Promise<void> {
    socket.write('[HP=62]:\r\n');
    await until(() => manager!.character.phase === 'in-game');
    // A room with a way out of it: the pvp reaction runs the same escape the
    // health floor does, and that escape sends a direction or nothing.
    socket.write('Town Square\r\nObvious exits: west\r\n');
    await until(() => manager!.character.room.exits.length > 0);
    socket.write('Vaelor just entered the Realm.\r\n');
    await until(() => manager!.character.online.some((who) => who.name === 'Vaelor'));
    socket.write('Vaelor moves to attack you!\r\n');
    await until(() => manager!.character.combat.attackers.length > 0);
  }

  it('tells the gang once per attacker, with the health riding along', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: pvpConfig({ notifyGang: true }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    await attacked(socket);
    await until(() => Buffer.concat(received).toString('latin1').includes('bg attacked by Vaelor'));
    const wire = Buffer.concat(received).toString('latin1');
    expect(wire).toContain('[HP=62]');
    expect(notices.some(composes('session.safety.pvpAlerted'))).toBe(true);

    // A blow line per round is one broadcast per window, not one per line.
    socket.write('Vaelor moves to attack you!\r\n');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const sends = Buffer.concat(received)
      .toString('latin1')
      .match(/bg attacked by Vaelor/g);
    expect(sends?.length).toBe(1);
  });

  it('runs when told to, whatever the retreat threshold says', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: pvpConfig({ action: 'retreat' }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    await attacked(socket);
    await until(() => Buffer.concat(received).toString('latin1').includes('w\r\n'));
    expect(notices.some(composes(RUNNING, { direction: 'w' }))).toBe(true);
  });

  /* The user, 2026-10-03: no run of any sort while nothing takes the character anywhere. */
  it('stays put when a player opens on a character going nowhere, and says so', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: pvpConfig({ action: 'retreat' }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    await attacked(socket);
    await until(() => notices.some(composes('session.safety.escapeStaying')));
    expect(Buffer.concat(received).toString('latin1')).not.toMatch(/\bw\r\n/);
  });

  /*
   * A player finishing a kill goes on hitting a character on the ground, and
   * the blow reaches this ahead of the session's gate (todo 760): the step
   * would be refused (`MoveCommand`). The gang alert still goes, answered
   * there and the way help is called, and it is the proof the blow was read.
   */
  it('calls the gang but does not run from the ground', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: pvpConfig({ notifyGang: true, action: 'retreat' }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));
    const seen = (): string => Buffer.concat(received).toString('latin1');

    socket.write('[HP=62]:\r\n');
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Town Square\r\nObvious exits: west\r\n');
    await until(() => manager!.character.room.exits.length > 0);
    socket.write('Vaelor just entered the Realm.\r\n');
    await until(() => manager!.character.online.some((who) => who.name === 'Vaelor'));
    socket.write('You drop to the ground!\r\n[HP=-3]:\r\n');
    await until(() => manager!.character.mortallyWounded && manager!.character.vitals.hp === -3);

    socket.write('Vaelor moves to attack you!\r\n[HP=-4]:\r\n');
    await until(() => seen().includes('bg attacked by Vaelor'));
    await until(() => manager!.character.vitals.hp === -4);
    expect(seen()).not.toMatch(/\bw\r\n/);
  });

  /* Todo 20261103-0930-01: a player the who list has never named is not a monster. */
  it('tells the gang about an attacker no listing names, and records why', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: pvpConfig({ notifyGang: true }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    socket.write('[HP=62]:\r\n');
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Zed slashes you for 9 damage!\r\n');
    await until(() => Buffer.concat(received).toString('latin1').includes('bg attacked by Zed'));
    expect(manager.character.online).toEqual([]);
    expect(notices.some(composes('session.safety.pvpUnlisted'))).toBe(true);
    const timer = () =>
      traces.flatMap((trace) => trace.safety).find((d) => d.action === 'pvp timer');
    await until(() => timer() !== undefined);
    expect(timer()).toMatchObject({
      acted: true,
      because: t('session.safety.whyPvpUnlisted', { attacker: 'Zed' })
    });
  });

  it('does nothing at all while both halves are off', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: pvpConfig() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    await attacked(socket);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const wire = Buffer.concat(received).toString('latin1');
    expect(wire).not.toContain('bg ');
    expect(wire).not.toMatch(/\bw\r\n/);
    expect(notices.some(composes(['session.safety.pvpAlerted', ...RUNNING]))).toBe(false);
  });
});

/**
 * The clock behind the modules that decide on a number and own none of their
 * own.
 *
 * Everything automated here hangs off a state change, and a state change needs
 * a status line — which a standing, idle character gets only when the server's
 * own regeneration moves a vital, once every thirty seconds. So a decision that
 * became right while the wire said nothing was not taken until the wire spoke,
 * or until the player pressed Enter. Measured 2026-09-02
 * (`logs/2026-09-02_09-08-19_festus.mudcap.jsonl`): a heal came off its
 * six-second cooldown at 97.6s and went out at 120.5s, on the player's own
 * keystroke — twenty-three seconds of *should have cast, did not*.
 *
 * A settings change is the same shape and the fastest way to state it: the
 * threshold that arrives is new, the character it applies to has not moved, and
 * nothing is coming from the server to notice it on.
 */
describe('re-deciding with nothing new from the wire', () => {
  const health = (restBelow: number): AutomationConfig => ({
    ...quiet,
    health: { ...DEFAULT_CONFIG.automation.health, restBelow }
  });

  /** In the realm, hurt, with the rest threshold off and a reader for the wire. */
  async function hurtAndStanding(): Promise<{ wire: () => string }> {
    const { sink } = collect();
    manager = build(sink, { automation: health(0) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('Health: 80/80 [100%]\r\n');
    await until(() => manager!.character.vitals.hpMax === 80);
    socket.write('[HP=30]:' + PROMPT_REPAINT);
    // The trigger really was read: the figure and its maximum both reached the
    // tracker, so what follows is a decision rather than a line nobody saw.
    await until(
      () => manager!.character.vitals.hp === 30 && manager!.character.vitals.hpMax === 80
    );
    return { wire: () => Buffer.concat(chunks).toString('latin1') };
  }

  it('acts on a threshold that arrives while the server is silent', async () => {
    const { wire } = await hurtAndStanding();
    expect(wire()).not.toContain('rest\r\n');
    // No further server output from here: the only thing that changed is the
    // setting, and the tick is the only thing that can notice it.
    manager!.configure(health(0.5), DEFAULT_CONFIG.connection.login);
    await until(() => wire().includes('rest\r\n'));
  });

  /*
   * And not before the character is in the realm, where there is nothing to
   * decide about.
   *
   * The positive control is the phase reaching `authenticating`: `unknown` is
   * what a freshly connected session already is, so waiting for "not in-game"
   * would have passed just as well on a menu prompt the client never framed —
   * and the assertion below is an absence, which is exactly the shape that
   * needs the trigger to have been *observed*.
   *
   * Nothing feeds it a health figure first, deliberately: walking out to a menu
   * is a character *leaving*, so `noteRealmPhase` clears the vitals on the way
   * past and there is no number left for a threshold to act on either way. What
   * this states is that the tick does not run at a menu at all.
   */
  it('decides nothing at a login menu', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: health(0.5) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('Please select a character: ');
    await until(() => manager!.character.phase === 'authenticating');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(Buffer.concat(chunks).toString('latin1')).not.toContain('rest\r\n');
  });

  /*
   * One clock for the life of the session, whatever the host does.
   *
   * `useRealm` is called from the constructor *and* again on every dial, so a
   * timer armed there left one live interval per connection with only the last
   * handle kept — and `dispose` then cleared one of them. An unref'd timer
   * still fires, into a queue whose own `enqueue` re-arms its timer, so a
   * closed tab went on deciding once a second and held its whole object graph
   * open.
   */
  it('arms one clock however many realms it is handed, and drops it on dispose', () => {
    vi.useFakeTimers();
    try {
      const { sink } = collect();
      const session = build(sink);
      const armed = vi.getTimerCount();
      expect(armed).toBeGreaterThan(0);
      session.useRealm(NO_REALM_PLAYERS);
      session.useRealm(NO_REALM_PLAYERS);
      expect(vi.getTimerCount()).toBe(armed);
      session.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Giving up on a step nothing answered, and everything that was waiting on it.
 *
 * Reported 2026-09-03 as a console reading *"A step went unanswered"* in the
 * middle of a walk whose rooms were arriving normally. The message was true —
 * a step really had been lost, somewhere back up the log — and the defect was
 * what happened next: `pendingMoves` falls only when a room or a refusal
 * answers the step, six things gate on it, and exactly one of them
 * (auto-combat) had a clock. So the client said one sentence, hit back again,
 * and left the character unable to run away, walk a route or run a loop for
 * the rest of the session with nothing further said.
 *
 * Driven end to end because that is where it lives: the claim is made on the
 * command path, the bound is in `Expectations`, and the recovery is read by
 * `Walker.start` — three files, none of which can see the failure alone.
 */
describe('a step the server never answers', () => {
  const life = 300;

  beforeEach(() => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      parse: { ...DEFAULT_INTERNAL.tuning.parse, staleMoveMs: life }
    });
  });
  afterEach(() => setTuning(DEFAULT_INTERNAL.tuning));

  /** In the realm, with one move sent and nothing coming back for it. */
  async function lostAStep(): Promise<{ socket: net.Socket; notices: string[] }> {
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Guild Street\r\nObvious exits: north, south\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === 'Guild Street');

    manager.send('n\r');
    // The claim really was made, so what follows is a bound lapsing rather
    // than a command the tracker never saw.
    await until(() => manager!.character.room.name === 'Guild Street');
    return { socket, notices };
  }

  /*
   * And the probe goes out on its own clock, not on the next line.
   *
   * Asked only when something arrived, a step followed by silence was probed
   * at the first line after it — a room answering a *later* command, arriving
   * past the write-off — and the probe then kept the stale step alive long
   * enough to be credited with that room: the smoke's `climb cliff` was filed
   * as the way `n` went. Here nothing at all arrives after the move, and the
   * `rm` has to reach the wire anyway.
   */
  it('probes a step on time through a silence, with nothing arriving', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      parse: { ...DEFAULT_INTERNAL.tuning.parse, staleProbeMs: 100, staleMoveMs: 2000 },
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 }
    });
    const { sink, notices } = collect();
    // On, because the probe is automation's: the queue refuses it otherwise.
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => sent.push(chunk));
    const wire = (): string => Buffer.concat(sent).toString('latin1');
    socket.write('Guild Street\r\nObvious exits: north, south\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === 'Guild Street');

    manager.send('n\r');
    await until(() => wire().includes('n\r\n'));
    // Nothing is written back from here on: the positive control for the
    // silence is that the move itself reached the wire.
    await until(() => wire().includes('rm\r\n'));
    expect(
      notices.some(
        composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
      )
    ).toBe(true);
    // Probed once: one `rm` answers the question, and a second only spends.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(wire().split('rm\r\n')).toHaveLength(2);
  });

  /*
   * The server backlogs its answers behind the player's half-typed line
   * (`TGSSocket.Send`), so a step taken just before a gossip is answered at
   * the Enter. Probed mid-line, the player read that the step was lost.
   */
  it('does not probe a step while the player is typing, and does after the commit', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      parse: { ...DEFAULT_INTERNAL.tuning.parse, staleProbeMs: 100, staleMoveMs: 2000 },
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 }
    });
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => sent.push(chunk));
    const wire = (): string => Buffer.concat(sent).toString('latin1');
    socket.write('Guild Street\r\nObvious exits: north, south\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === 'Guild Street');

    manager.send('n\r');
    manager.send('-need');
    await until(() => wire().includes('-need'));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(wire()).not.toContain('rm\r\n');
    expect(
      notices.some(
        composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
      )
    ).toBe(false);

    // Positive control: the same silence, the line committed, and the probe.
    manager.send(' gear\r');
    await until(() => wire().includes('rm\r\n'));
    expect(
      notices.some(
        composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
      )
    ).toBe(true);
  });

  it('gives up on it, and says which step, once', async () => {
    const { socket, notices } = await lostAStep();

    // Nothing answers the move. The bound lapses on the next line off the wire,
    // because what the server owes this client is a fact about the wire.
    await new Promise((resolve) => setTimeout(resolve, life + 50));
    socket.write('[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() =>
      notices.some(
        composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
      )
    );

    const said = notices.filter(
      composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
    );
    expect(said).toHaveLength(1);
    // Said in whole seconds off the tuning key rather than as a bare number.
    expect(said[0]).toBe(t('session.walk.claimLapsed', { command: 'n', seconds: 0 }));
  });

  /*
   * The half the report was about: everything that was waiting on the claim
   * starts working again.
   *
   * Auto-combat is the one of the six that sends a command, so it is what can
   * be *seen* from here — and its refusal while a step is outstanding is right
   * (a fight opened now lands in the room being left). What was wrong is that
   * the refusal was permanent. The two assertions are each other's control:
   * silence before the bound and a swing after it, from one unchanged stream
   * of blows.
   */
  it('lets what was waiting on it work again', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: [],
        combat: { ...DEFAULT_CONFIG.automation.combat, retaliate: true }
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write(
      'Guild Street\r\nAlso here: slime beast.\r\nObvious exits: north, south\r\n[HP=56/MA=12]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.character.room.occupants.length === 1);

    manager.send('n\r');
    await until(() => wire().includes('n\r\n'));

    // It opens on the character while the step is still outstanding. Nothing
    // is swung back: a fight opened now would land in the room being left.
    socket.write('The slime beast slashes you for 3 damage!\r\n');
    socket.write('[HP=53/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.combat.attackers.includes('slime beast'));
    expect(wire()).not.toContain('slime beast');

    // Nothing ever answers the step. Past the bound, the same blow is hit back.
    await new Promise((resolve) => setTimeout(resolve, life + 50));
    socket.write('The slime beast slashes you for 3 damage!\r\n');
    socket.write('[HP=50/MA=12]:' + PROMPT_REPAINT);
    await until(() => wire().includes('slime beast'));
  });

  /*
   * Todo 759, `logs/2026-09-16_09-47-24_festus.mudcap.jsonl` t=13378496: a
   * step answered 56s late, its claim lapsed, so the room landed unplaced and
   * eight status lines came in the same read. The loop asked on each one, and
   * each prompt's credit put the last ask on the wire before the next was
   * proposed, so the coalesce key never saw two queued: five `rm`s in 3ms.
   */
  it('asks where a late room is once, however many prompts follow it', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      parse: { ...DEFAULT_INTERNAL.tuning.parse, staleMoveMs: life },
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 },
      // Only the answer may re-plan the leg here, never the backstop.
      loop: { ...DEFAULT_INTERNAL.tuning.loop, locateWaitMs: 60_000 }
    });
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    const asked = (): number => Buffer.concat(chunks).toString('latin1').split('rm\r\n').length - 1;
    socket.write('[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Home\r\nObvious exits: north, south\r\n');
    socket.write('Location: 1,2140\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);

    // The step goes out and nothing answers it until its claim has lapsed.
    manager.send('n\r');
    await until(() =>
      notices.some(
        composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
      )
    );
    socket.write('Dark Alley\r\nObvious exits: east\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === 'Dark Alley');
    expect(manager.character.room.number).toBeNull();

    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    await until(() => asked() === 1);
    // Seven more prompts in one read, the last one's figure the proof all were read.
    const prompts = [56, 56, 56, 55, 55, 55, 54].map((hp) => `[HP=${hp}/MA=12]:` + PROMPT_REPAINT);
    socket.write(prompts.join(''));
    await until(() => manager!.character.vitals.hp === 54);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(asked()).toBe(1);

    // Positive control: the answer places the character and the lap goes on.
    socket.write('Location: 1,2140\r\n[HP=54/MA=12]:' + PROMPT_REPAINT);
    await until(() => (manager!.loops.place?.lapBegunAt ?? null) !== null);
    expect(asked()).toBe(1);
  });

  /*
   * Todo 764: one silence, two askers. A lap waiting on a move asked `rm` on
   * its own backstop (`locateWaitMs`) and the claim's stale probe asked again
   * on its own key (`staleProbeMs`): coalescing stops at the socket, so both
   * went out. The claim's own probe is the one asker.
   */
  it('asks once about a move nothing answers, whether a lap waits on it or not', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      parse: { ...DEFAULT_INTERNAL.tuning.parse, staleProbeMs: 300, staleMoveMs: 60_000 },
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 },
      // The backstop due first, as it is by default (2.5s against 3s).
      loop: { ...DEFAULT_INTERNAL.tuning.loop, locateWaitMs: 150 }
    });
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    const asked = (): number => Buffer.concat(chunks).toString('latin1').split('rm\r\n').length - 1;
    socket.write('[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Home\r\nObvious exits: north, south\r\n');
    socket.write('Location: 1,2140\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    const before = asked();

    manager.send('n\r');
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    // Past both clocks, several backstops over.
    await until(() => asked() > before);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(asked() - before).toBe(1);

    // Positive control: the probe's answer settles the step and the lap goes on.
    socket.write('Location: 1,2140\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => (manager!.loops.place?.lapBegunAt ?? null) !== null);
    expect(asked() - before).toBe(1);
  });

  /* And a step that *is* answered costs nothing: the claim goes when the room
     comes, and no notice is raised. */
  it('says nothing at all when the room arrives', async () => {
    const { socket, notices } = await lostAStep();
    socket.write(
      'Guild Street\r\nObvious exits: north, south, east\r\n[HP=56/MA=12]:' + PROMPT_REPAINT
    );
    await until(() => manager!.character.room.exits.length === 3);
    await new Promise((resolve) => setTimeout(resolve, life + 50));
    socket.write('[HP=56/MA=12]:' + PROMPT_REPAINT);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(
      notices.filter(composes(['session.walk.claimLapsed', 'session.walk.claimLapsedUntyped']))
    ).toEqual([]);
  });
});

/*
 * Auto-combat off is off (the user, 2026-10-02): hit round after round with
 * the switch off, nothing is swung and the switch is never turned on. The
 * switch is the session's (todo 20261102-1830-01), and a dial turns it back on.
 */
describe('auto-combat off while being hit', () => {
  const config = (): AutomationConfig => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: []
  });

  it('never turns it on and never hits back', async () => {
    const collected = collect();
    const flips: string[] = [];
    const sink: SessionSink = {
      ...collected.sink,
      switchAutomationNow: (name, on) => {
        flips.push(`${name}:${String(on)}`);
        return true;
      }
    };
    manager = build(sink, { automation: config() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    manager.switches.set('combat', false);
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write(
      'Guild Street\r\nAlso here: slime beast.\r\nObvious exits: north, south\r\n[HP=56/MA=12]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.character.room.occupants.length === 1);
    for (const hp of [53, 50, 47]) {
      socket.write(
        `The slime beast slashes you for 3 damage!\r\n[HP=${hp}/MA=12]:` + PROMPT_REPAINT
      );
      // Positive control: each blow is read before the absence is asserted.
      await settled(hp);
    }
    expect(flips).toEqual([]);
    expect(manager.switches.on('combat')).toBe(false);
    expect(wire()).not.toContain('slime beast');
  });

  /* Todo 20261102-1830-01: a switch turned off for now is back on at the next dial. */
  it('is turned back on at a reconnect, and says so', async () => {
    const collected = collect();
    manager = build(collected.sink, { automation: config() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await client();
    manager.switches.set('combat', false);
    // Positive control: off, and nothing has said it is back on.
    expect(manager.switches.on('combat')).toBe(false);
    expect(collected.notices).not.toContain(t('automation.combat.onAtDial'));
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    expect(manager.switches.on('combat')).toBe(true);
    expect(collected.notices.filter((n) => n === t('automation.combat.onAtDial'))).toHaveLength(1);
    // The trace carries it to the toolbar.
    expect(manager.automation.held).toEqual({ combat: true });
  });
});

/*
 * A lost socket is not the character leaving: it stands wherever the link
 * went, with whatever was in the room, and `Reconnect` dials it back. What it
 * was doing has to still be there when it is — before this, the loop was left
 * nominally running on the closed socket with the leg booked as a failed stop,
 * and the next dial reset it to nothing.
 */
describe('picking up after a lost connection', () => {
  const dial = () => ({ host: '127.0.0.1', port, encoding: 'cp437' as const });
  const automation = (): AutomationConfig => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: []
  });

  /** Into the realm and placed at Home, on this socket. */
  async function placed(socket: net.Socket): Promise<void> {
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
  }

  it('holds a running loop through the loss, and walks it on once the character is back and placed', async () => {
    const { sink, notices, drops } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    expect(
      manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character)
    ).toBeNull();

    first.destroy();
    await until(() => manager!.loops.progress.hold === 'offline');
    expect(manager.loops.progress).toMatchObject({ status: 'running', name: 'lap', stop: 1 });
    // And it is still reported as a loss, so `Reconnect` dials it back.
    expect(drops).toEqual([null]);

    // Dialled back to the same address: the loop is carried, still held.
    await manager.connect(dial());
    const second = await client(1);
    expect(manager.loops.progress).toMatchObject({ status: 'running', hold: 'offline' });
    second.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // In the realm is not enough: nothing is planned from an unknown room.
    expect(manager.loops.progress.hold).toBe('offline');
    await until(() => notices.includes(t('session.reconnect.waitingToBePlaced')));

    second.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.loops.progress.hold === null);
    expect(manager.loops.progress).toMatchObject({ status: 'running', name: 'lap', stop: 1 });
    expect(notices).toContain(t('automation.loops.walkingOnAfterReconnect'));
  });

  /*
   * Yang, 2026-11-11: stock MajorMUD has no `rm`, the relogin room could not
   * be placed, and the lap waited thirteen hours for a room nothing walked to.
   */
  it('steps through an exit to be placed where the realm cannot say where the character is', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    expect(
      manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character)
    ).toBeNull();
    first.destroy();
    await until(() => manager!.loops.progress.hold === 'offline');

    await manager.connect(dial());
    const second = await client(1);
    const sent = wire(second);
    second.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    manager.send('rm\r');
    second.write('You say "rm"\r\n');
    await until(() => notices.includes(t('session.loop.locateUnavailable', { command: 'rm' })));
    second.write(
      'Sewer Tunnel, Intersection\r\nObvious exits: north, south, east\r\n[HP=100/MA=50]:' +
        PROMPT_REPAINT
    );
    await until(() => notices.includes(t('session.loop.placingStep', { direction: 'n' })));
    // The prompts that answer what entering the realm asked free the queue.
    second.write(('[HP=100/MA=50]:' + PROMPT_REPAINT).repeat(3));
    await until(() => /(^|\n)n\r\n/.test(sent()));
    expect(manager.loops.progress.hold).toBe('offline');
  });

  /* The last room outlives the socket, but it is where the character was, not where the server put it. */
  it('does not walk on from a remembered room, only from one the server placed', async () => {
    let room: KeptRoom | null = null;
    let kept: Underway = NOTHING_UNDERWAY;
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallRoom: () => room,
      rememberRoom: (place) => {
        room = place;
      },
      recallUnderway: () => kept,
      rememberUnderway: (underway) => {
        kept = underway;
      }
    };
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    expect(room).toMatchObject({ map: 1, room: 2140 });
    expect(
      manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character)
    ).toBeNull();
    first.destroy();
    await until(() => manager!.loops.progress.hold === 'offline');

    await manager.connect(dial());
    const second = await client(1);
    second.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // The positive control: the record's room is standing, as remembered.
    expect(manager.character.room).toMatchObject({ number: 2140, resolvedBy: 'remembered' });
    await until(() => notices.includes(t('session.reconnect.waitingToBePlaced')));
    expect(manager.loops.progress.hold).toBe('offline');

    second.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.loops.progress.hold === null);
    expect(manager.character.room.resolvedBy).not.toBe('remembered');
  });

  /* Disconnect and quit are not Stop (todo 01): the lap is held as a loss holds it. */
  it('holds the loop through a disconnect this client asked for, and walks it on at the next dial', async () => {
    const { sink, notices, drops } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    await placed(await client());
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);

    manager.disconnect();
    await until(() => manager!.state.phase === 'closed');
    expect(manager.loops.progress).toMatchObject({ status: 'running', hold: 'offline' });
    expect(manager.loops.carried).toBe(true);
    // Still not a loss: nothing dials a Disconnect back.
    expect(drops).toEqual([]);

    await manager.connect(dial());
    await placed(await client(1));
    await until(() => manager!.loops.progress.hold === null);
    expect(manager.loops.progress).toMatchObject({ status: 'running', name: 'lap' });
    expect(notices).toContain(t('automation.loops.walkingOnAfterReconnect'));
  });

  /* Stop on a held lap is the player ending it, and no line follows to say so: the publish writes it. */
  it('writes a lap stopped while the socket is closed as stopped', async () => {
    let kept: Underway = NOTHING_UNDERWAY;
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallUnderway: () => kept,
      rememberUnderway: (underway) => {
        kept = underway;
      }
    };
    const { sink } = collect();
    manager = build(sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    await placed(await client());
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    expect(kept.lap).toMatchObject({ running: true });

    manager.disconnect();
    await until(() => manager!.state.phase === 'closed');
    expect(kept.lap).toMatchObject({ running: true });
    manager.stopMoving();
    expect(kept.lap).toMatchObject({ running: false, loop: { name: 'lap' } });
  });

  /*
   * Rayzor, 2026-10-28: the listing is a batch, which never reached `Remotes`,
   * so Brakkle stayed owed all evening and the lap never walked on. The rows
   * are from 2026-10-29_01-15-40_rayzor.mudcap.jsonl (UTC), own row first.
   */
  it('walks the lap on once a party list prints the member a lost connection took out', async () => {
    let kept: Underway = NOTHING_UNDERWAY;
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallUnderway: () => kept,
      rememberUnderway: (underway) => {
        kept = underway;
      }
    };
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    first.write('Soul started to follow you.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.party.members.length > 0);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    first.destroy();
    await until(() => manager!.loops.progress.hold === 'offline');

    await manager.connect(dial());
    const second = await client(1);
    const seen = wire(second);
    await placed(second);
    await until(() => manager!.loops.progress.status === 'stopped');
    expect(notices).toContain(
      t('automation.loops.stopped', {
        reason: t('session.loop.pausedForRejoin', { who: 'Soul' })
      })
    );

    second.write('Soul started to follow you.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => /\bpar(ty)?\r\n/.test(seen()));
    second.write(
      'The following people are in your travel party:\r\n' +
        '  Rayzor Blade                  (Priest)     [M: 18%] [H: 87%]  - Frontrank\r\n' +
        '  Soul                          (Ninja)               [H:100%]  - Frontrank\r\n' +
        '[HP=100/MA=50]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.loops.progress.status === 'running');
    expect(notices).toContain(t('automation.loops.resumed'));
  });

  /*
   * Rayzor, 2026-10-29, the user's log: Brakkle hung up and reconnected where
   * he stood, so he never arrived and was never invited, and the lap walked
   * on at 3am. The lines are the log's, in its order.
   */
  it('asks the party list on a member hanging up, invites him back where he stands, and waits for the list', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const socket = await client();
    const seen = wire(socket);
    const lists = (): number => seen().match(/\bpar(ty)?\r\n/g)?.length ?? 0;
    const prompt = '[HP=114/135,MA=9/123]:' + PROMPT_REPAINT;
    await placed(socket);
    socket.write(
      'Brakkle just entered the Realm.\r\nBrakkle walks into the room from the north.\r\n' +
        'Brakkle started to follow you.\r\n' +
        prompt
    );
    await until(() => manager!.character.party.members.some((m) => m.name === 'Brakkle'));
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);

    const before = lists();
    socket.write(
      'Brakkle is no longer following you.\r\nYour party has been disbanded.\r\n' +
        'Brakkle just disconnected!!!\r\nBrakkle just disconnected!!!\r\n' +
        prompt
    );
    await until(() => lists() > before);
    await until(() => manager!.loops.progress.status === 'stopped');
    expect(notices).toContain(
      t('automation.loops.stopped', {
        reason: t('session.loop.pausedForRejoin', { who: 'Brakkle' })
      })
    );
    socket.write(
      'You are not in a party at the present time.\r\n' +
        '  Rayzor Blade                  (Priest)     [M:  7%] [H: 84%]  - Frontrank\r\n' +
        prompt
    );

    socket.write(
      'Brakkle just entered the Realm.\r\nBrakkle walks into the room from nowhere.\r\n' + prompt
    );
    await until(() => /invite Brakkle\r\n/.test(seen()));
    expect(manager.character.room.occupants.filter((o) => o.name === 'Brakkle')).toHaveLength(1);

    const joined = lists();
    socket.write('Brakkle started to follow you.\r\n' + prompt);
    await until(() => lists() > joined);
    expect(manager.loops.progress.status).toBe('stopped');
    socket.write(
      'The following people are in your travel party:\r\n' +
        '  Rayzor Blade                  (Priest)     [M:  7%] [H: 84%]  - Frontrank\r\n' +
        '  Brakkle                       (Ninja)               [H:100%]  - Frontrank\r\n' +
        prompt
    );
    await until(() => manager!.loops.progress.status === 'running');
  });

  /* A quit disposes the session; the character's record is what carries the lap to the next launch. */
  it('picks up the lap the last launch was running, from the character record', async () => {
    let kept: Underway = NOTHING_UNDERWAY;
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallUnderway: () => kept,
      rememberUnderway: (underway) => {
        kept = underway;
      }
    };
    const before = collect();
    manager = build(before.sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    expect(kept.lap).toMatchObject({ running: true, index: 0, loop: { name: 'lap' } });
    manager.dispose();

    const after = collect();
    manager = build(after.sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    expect(manager.loops.progress).toMatchObject({ status: 'running', hold: 'offline' });
    expect(after.notices).toContain(t('automation.loops.carriedOver', { loopName: 'lap' }));
    await placed(await client(1));
    await until(() => manager!.loops.progress.hold === null);
    expect(manager.loops.progress).toMatchObject({ status: 'running', name: 'lap' });
  });

  /* A loop is a list of rooms in one realm. */
  it('puts the loop down when the next dial is to a different realm, and says so', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    first.destroy();
    await until(() => manager!.loops.progress.hold === 'offline');

    const other = net.createServer((socket) => socket.on('error', () => {}));
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const otherPort = (other.address() as net.AddressInfo).port;
    try {
      await manager.connect({ host: '127.0.0.1', port: otherPort, encoding: 'cp437' });
      expect(manager.loops.progress.status).toBe('idle');
      expect(notices).toContain(
        t('automation.loops.stopped', { reason: t('session.loop.stoppedRealmChanged') })
      );
    } finally {
      manager.disconnect();
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  });

  /*
   * And a lap that was **stopped** when the link went, which is the case a
   * stop keeping its place created.
   *
   * The guard read `if (carried) stop(...)`, which worked while a stopped lap
   * was one nothing carried. Since a stop is a pause the lap is carried too,
   * and `stop()` early-returns on one — so nothing was said, `offline` was
   * never cleared, `carried` stayed true and the reset below it was skipped:
   * the old realm's lap survived into the new one with the old world's room
   * ids in it, and the card offered play on it.
   */
  it('puts a stopped lap down too, rather than carrying it into another realm', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    manager.stopMoving();
    first.destroy();
    // The positive control: it really was carried, so the drop below is a
    // decision rather than a lap that was never there.
    await until(() => manager!.loops.carried);

    const other = net.createServer((socket) => socket.on('error', () => {}));
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const otherPort = (other.address() as net.AddressInfo).port;
    try {
      await manager.connect({ host: '127.0.0.1', port: otherPort, encoding: 'cp437' });
      expect(manager.loops.progress).toMatchObject({ status: 'idle', name: null });
      expect(manager.loops.carried).toBe(false);
      expect(manager.movement).toEqual({
        kind: null,
        moving: false,
        resumable: false,
        onTrack: false
      });
      expect(notices).toContain(
        t('automation.loops.stopped', { reason: t('session.loop.stoppedRealmChanged') })
      );
    } finally {
      manager.disconnect();
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  });

  /* Four rooms in a line, each with its own name so nothing is ambiguous. */
  const line = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-pickup-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Gate', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Road', x: { n: { m: 1, r: 3 }, s: { m: 1, r: 1 } } },
      { m: 1, r: 3, n: 'Bridge', x: { n: { m: 1, r: 4 }, s: { m: 1, r: 2 } } },
      { m: 1, r: 4, n: 'Square', x: { s: { m: 1, r: 3 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: 4, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  it('plans the route the player was walking again, from wherever the character is now', async () => {
    const world = line();
    const { sink, notices } = collect();
    manager = build(sink, { world, automation: automation() });
    await manager.connect(dial());
    const first = await client();
    const before: Buffer[] = [];
    first.on('data', (chunk) => before.push(chunk));
    first.write('[HP=34]:' + PROMPT_REPAINT);
    first.write('Location:            1,4\r\nSquare\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 4);
    const route = world.route('1/4', '1/1');
    expect(route.steps).toHaveLength(3);
    expect(manager.walker.start(route, manager.character)).toBeNull();
    await until(() => Buffer.concat(before).toString('latin1').includes('s\r\n'));

    first.destroy();
    await until(() => manager!.walker.progress.status === 'stopped');

    await manager.connect(dial());
    const second = await client(1);
    const after: Buffer[] = [];
    second.on('data', (chunk) => after.push(chunk));
    // The step had landed before the link went, so the character is a room on.
    second.write('[HP=34]:' + PROMPT_REPAINT);
    second.write('Location:            1,3\r\nBridge\r\nObvious exits: north, south\r\n');
    await until(() => manager!.walker.progress.status === 'walking');
    // Two steps left, not three: planned from Bridge, not from the old route.
    expect(manager.walker.progress).toMatchObject({ total: 2, destination: 'Gate' });
    await until(() => Buffer.concat(after).toString('latin1').includes('s\r\n'));
    expect(notices).toContain(t('session.walk.resumed', { destination: 'Gate' }));
  });

  /* Dialled back into the lair it was standing in and killed before the entry
     probe placed it: the temple is where it is now, and the route it was
     walking would lead back out. */
  it('drops the route when the character dies before it is placed', async () => {
    const world = line();
    const { sink, notices } = collect();
    manager = build(sink, { world, automation: automation() });
    await manager.connect(dial());
    const first = await client();
    first.write('[HP=34]:' + PROMPT_REPAINT);
    first.write('Location:            1,4\r\nSquare\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 4);
    expect(manager.walker.start(world.route('1/4', '1/1'), manager.character)).toBeNull();
    first.destroy();
    await until(() => manager!.walker.progress.status === 'stopped');

    await manager.connect(dial());
    const second = await client(1);
    second.write('[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    second.write('You have been killed!\r\n');
    await until(() =>
      notices.includes(
        t('session.walk.notResumed', {
          destination: 'Gate',
          reason: t('session.loop.stoppedDied')
        })
      )
    );
    // The temple places the character; nothing is picked up from it.
    second.write('Location:            1,3\r\nBridge\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 3);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(manager.walker.progress.status).not.toBe('walking');
  });

  /* A stopped lap is carried stopped, so nothing walks on when the room
     arrives and the client must not say that something will. The placement
     letting the carry go is the positive control. */
  it('carries a stopped lap stopped, without promising that it walks on', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    manager.stopMoving();
    first.destroy();
    await until(() => manager!.loops.carried);

    await manager.connect(dial());
    const second = await client(1);
    second.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    second.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => !manager!.loops.carried);
    expect(manager.loops.progress).toMatchObject({ status: 'stopped', name: 'lap' });
    expect(notices).not.toContain(t('session.reconnect.waitingToBePlaced'));
    expect(notices).not.toContain(t('automation.loops.walkingOnAfterReconnect'));
  });

  /* Disconnect is not Stop (todo 01): the route is picked up as a loss's is. */
  it('walks the route on after a disconnect this client asked for', async () => {
    const world = line();
    const { sink, notices } = collect();
    manager = build(sink, { world, automation: automation() });
    await manager.connect(dial());
    const first = await client();
    first.write('[HP=34]:' + PROMPT_REPAINT);
    first.write('Location:            1,4\r\nSquare\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 4);
    expect(manager.walker.start(world.route('1/4', '1/1'), manager.character)).toBeNull();

    manager.disconnect();
    await until(() => manager!.state.phase === 'closed');
    await manager.connect(dial());
    const second = await client(1);
    second.write('[HP=34]:' + PROMPT_REPAINT);
    second.write('Location:            1,3\r\nBridge\r\nObvious exits: north, south\r\n');
    await until(() => manager!.walker.progress.status === 'walking');
    expect(notices).toContain(t('session.walk.resumed', { destination: 'Gate' }));
  });
});

/*
 * A word this realm does not have, learned from the realm saying it out loud.
 *
 * `You say "<command>"` is this server family's answer to a word its dispatch
 * table has no entry for — speech in the room, seen by everybody standing
 * there. It used to retire `rm` and nothing else, so every other word the
 * realm spoke aloud was asked again on the next tick and said again.
 */
describe('a command this realm has no word for', () => {
  const dial = () => ({ host: '127.0.0.1', port, encoding: 'cp437' as const });

  it('is said once, and only for words the realm’s own table names', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    // The locate keeps its own sentence: a realm with no `rm` is one where
    // knowing where the character stands is dead reckoning and nothing else.
    const retired = t('session.loop.locateUnavailable', { command: 'rm' });
    socket.write('You say "rm"\r\n');
    await until(() => notices.includes(retired));
    expect(notices.filter((line) => line === retired)).toHaveLength(1);

    /*
     * Again under another spelling, and it is the same fact — not a second
     * line about it. The server does no prefix matching and `rm`, `roo` and
     * `room` are one command to it, which is why the set holds command names.
     */
    socket.write('You say "room"\r\n');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(notices.filter((line) => line === retired)).toHaveLength(1);
    expect(
      notices.some((line) => line === t('session.realm.commandUnavailable', { command: 'room' }))
    ).toBe(false);

    /*
     * And a word the command table does not name says nothing. A text exit is
     * room data — `go manhole` is missing from every realm's table by
     * construction — so refusing one here is not a fact about this realm's
     * vocabulary, and retiring it would take a real way through the realm
     * away from every room that has one.
     */
    const before = notices.length;
    socket.write('You say "go manhole"\r\n');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(notices).toHaveLength(before);
  });

  /*
   * Todo 846: `a y` said back means no monster here matched `y` (captures
   * 057:5, 053:158, 002:382), not that the realm has no `a`. Retiring
   * `Attack` from it stopped every attack until the realm visit ended. The
   * control is a bare word said back, which still retires its command.
   */
  it('keeps a command whose argument matched nothing, and retires a bare word', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=489/MA=171]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    manager.send('a y\r');
    socket.write('You say "a y"\r\n[HP=489/MA=171]:' + PROMPT_REPAINT);
    await until(() => manager!.lines.some((line) => line.plain === 'You say "a y"'));
    manager.send('sea\r');
    socket.write('You say "sea"\r\n');
    await until(() => notices.includes(t('session.realm.commandUnavailable', { command: 'sea' })));

    expect(notices).not.toContain(t('session.realm.commandUnavailable', { command: 'a y' }));
    expect(manager.queue.enqueue({ command: 'a rat', priority: 'combat' })).toBe(true);
    expect(manager.queue.enqueue({ command: 'sea', priority: 'probe' })).toBe(false);
  });

  /*
   * How the MajorMUD lineage actually refuses it — measured on
   * bbs.bearfather.net 2026-09-05, where `rm` came back `Your command had no
   * effect.` privately rather than being spoken in the room. The sentence
   * names nothing, so the word is the status line's own echo.
   */
  it('learns it from MajorMUD’s quiet refusal, off the status line’s echo', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=40/MA=7]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    socket.write('[HP=40/MA=7]:rm' + PROMPT_REPAINT);
    socket.write('Your command had no effect.\r\n');
    await until(() => notices.includes(t('session.loop.locateUnavailable', { command: 'rm' })));

    // And that is the lineage as well, so `ab` is never tried either.
    expect(manager.queue.enqueue({ command: 'ab', priority: 'probe' })).toBe(false);
    // `pro` is not on the list — MajorMUD answers it, it just carries no
    // coordinates — so it is left alone.
    expect(manager.queue.enqueue({ command: 'pro', priority: 'probe' })).toBe(true);

    /*
     * The limit that makes it safe: the same sentence answers a word the realm
     * *does* have that did nothing — `med` for a class with no mana — so it
     * must not retire an arbitrary command the way a spoken refusal can.
     */
    socket.write('[HP=40/MA=7]:sea' + PROMPT_REPAINT);
    socket.write('Your command had no effect.\r\n');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(manager.queue.enqueue({ command: 'sea', priority: 'probe' })).toBe(true);
  });

  /*
   * A command confusion threw away — todo 02, reported 2026-09-06.
   *
   * `ActionFigure.CheckConfusion` discards whatever was sent at the top of
   * `Player.HandleCommand`, so nothing ran. Two facts follow and both are
   * driven from the echo, because the sentence names nothing: no room is
   * coming, and the decision that produced the command still holds. In the
   * report a loop's `e` was fumbled, nothing re-sent it, and the walk waited
   * out its eight-second deadline and gave up.
   */
  it('sends an automated command again when the realm throws it away', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=134/MA=24]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    const written: string[] = [];
    socket.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')));
    manager.queue.enqueue({ command: 'e', priority: 'movement' });
    await until(() => written.join('').includes('e'));

    socket.write('[HP=134/MA=24]:e' + PROMPT_REPAINT);
    socket.write('You fumble in confusion!\r\n');
    await until(() => notices.includes(t('automation.queue.fumbledResend', { command: 'e' })));

    /*
     * And sent again once the server's own fumble delay has passed. The
     * prompts are what release the acknowledgement credit the entry probe is
     * holding, exactly as they do in a real session.
     */
    for (let tick = 0; tick < 8; tick += 1) {
      socket.write('[HP=134/MA=24]:' + PROMPT_REPAINT);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(written.filter((chunk) => chunk.trim() === 'e')).toHaveLength(2);
  });

  /*
   * `GMUDInGameState.Process` at twenty queued: the slow-down line, then this,
   * and the command dropped (todo 65). The same two facts as a fumble.
   */
  it('sends an automated command again when the realm ignores it for typing too quickly', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=134/MA=24]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    const written: string[] = [];
    socket.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')));
    manager.queue.enqueue({ command: 'e', priority: 'movement' });
    await until(() => written.join('').includes('e'));

    socket.write('[HP=134/MA=24]:e' + PROMPT_REPAINT);
    socket.write("Why don't you slow down for a few seconds?\r\n");
    socket.write('You are typing too quickly - command ignored\r\n');
    await until(() => notices.includes(t('automation.queue.fumbledResend', { command: 'e' })));
  });

  /*
   * Rayzor on Paradigm, 2026-11-10: a walk's `sn` went out behind the username
   * and the server read it as the password.
   */
  it('takes nothing automated at a login prompt, and takes it after the status line', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('Please enter your password: ');
    await until(() => manager!.character.phase === 'authenticating');
    expect(manager.queue.offer({ command: 'sn', priority: 'movement' })).toBe('not-in-realm');

    socket.write('\r\n[HP=134/MA=24]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    expect(manager.queue.offer({ command: 'sn', priority: 'movement' })).toBe('queued');
  });

  /*
   * Not a person's own typing. The queue never sees it, and the echo is what
   * says which of the two the fumbled command was.
   */
  it('does not replay an automated command when the player’s own was fumbled', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=134/MA=24]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    manager.queue.enqueue({ command: 'e', priority: 'movement' });
    await new Promise((resolve) => setTimeout(resolve, 25));

    socket.write('[HP=134/MA=24]:bank' + PROMPT_REPAINT);
    socket.write('You fumble in confusion!\r\n');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(notices.some(composes('automation.queue.fumbledResend'))).toBe(false);
  });

  /*
   * The lineage answers the question the first try would have answered, and
   * the first try is the broadcast. Once a tell has said MajorMUD, every
   * GreaterMUD-only command is refused without ever being sent.
   */
  it('refuses a GreaterMUD-only command outright once the lineage is known', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    /*
     * `rm` spoken aloud is both facts at once: this realm has no `rm`, and a
     * realm with no `rm` is the MajorMUD lineage. The second is the one under
     * test — `ab` is never sent at all, so the refusal that would have taught
     * it is never spent.
     */
    socket.write('You say "rm"\r\n');
    await until(() => notices.includes(t('session.loop.locateUnavailable', { command: 'rm' })));

    expect(manager.queue.enqueue({ command: 'ab', priority: 'probe' })).toBe(false);
    expect(notices).toContain(t('session.realm.commandUnavailable', { command: 'ab' }));
    // A command both lineages have is untouched, and so is `pro` — measured
    // present on MajorMUD, carrying no coordinates rather than no answer.
    expect(manager.queue.enqueue({ command: 'st', priority: 'probe' })).toBe(true);
    expect(manager.queue.enqueue({ command: 'pro', priority: 'probe' })).toBe(true);
  });
});

/*
 * A corridor the server refuses is avoided for the session — and taken back the
 * moment the server prints it.
 *
 * todo 04, reported with the room number in it: `Crypt, Stone Hallway` 1/1056
 * leaves north through `Hidden/Needs 2 Actions`, the walk was refused, and the
 * console said *the realm data promised an exit n that the realm refuses*. The
 * exit is in the file with both its levers; what the server said was that the
 * way is **shut**. Two things were wrong with writing that down: the sentence
 * accused the data of the one thing it had right, and nothing ever took the
 * entry out again — so a player who walked over and pulled the levers by hand
 * found every route still avoiding the corridor until they reconnected.
 */
describe('a corridor the server refused', () => {
  const shut = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-shut-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Stone Hallway', x: { n: { m: 1, r: 2, i: 'Hidden/Passable' } } },
      { m: 1, r: 2, n: 'Beyond', x: { s: { m: 1, r: 1 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: 2, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  it('says the way is shut rather than absent, and uses it again once the room lists it', async () => {
    const world = shut();
    const { sink, notices } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    // In the realm: before a status line the queue takes no step.
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,1\r\nStone Hallway\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 1);

    const route = world.route('1/1', '1/2');
    expect(route.steps).toHaveLength(1);
    const written: string[] = [];
    socket.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')));
    expect(manager!.walker.start(route, manager!.character)).toBeNull();
    // The step is on the wire before the server refuses it.
    await until(() => written.join('').split('\r\n').includes(route.steps[0]!.command));

    socket.write('There is no exit in that direction!\r\n');
    /*
     * **Shut, not invented.** The realm data records this exit as hidden, so
     * the refusal is the data being right; the other sentence would accuse it
     * of the one thing it got correct.
     */
    await until(() => notices.some(composes('session.walk.exitShut')));
    expect(notices.some(composes('session.walk.exitRefused'))).toBe(false);

    /*
     * And now somebody pulls the levers by hand and the room lists the way.
     * A fact the server printed outranks a guess this client made — the same
     * source `Barriers.mustSearchFirst` reads to decide a hidden exit has been
     * found.
     */
    socket.write('Stone Hallway\r\nObvious exits: north, south\r\n');
    // Canonical short, as every direction on screen is — it is what the realm
    // database uses and what the refusal above named.
    await until(() => notices.includes(t('session.walk.exitBackOpen', { direction: 'n' })));
  });
});

/*
 * What this character costs to move, as the router prices it — todo 00,
 * 2026-09-06.
 *
 * The whole of that todo is the router learning to read seven conditions, and
 * every one of them is worthless if the facts never arrive: a price computed
 * against `raceId: undefined` is the flat discouragement it replaced, and it
 * would look identical in `WorldGraph`'s own tests, which hand the traveller
 * in. `travellerNow` is the join, and until now nothing exercised it — the
 * class join shipped with todo 03 untested at this level for the same reason.
 *
 * So this drives the four facts in over the wire, in the blocks the server
 * actually prints them in, and asks the manager for the traveller.
 */
describe('what this character costs to move', () => {
  /**
   * One room, and the tables the joins read: the `Races` and `Classes` rows a
   * stat sheet's words resolve against, and the two item rows a pack's names
   * do.
   */
  const tabled = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-traveller-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({
            v: 23,
            source: 'test',
            rooms: 1,
            generatedAt: 'x',
            races: [{ id: 13, n: 'Kang', ab: [[21, 100]] }],
            classes: [{ id: 3, n: 'Paladin' }],
            items: [
              { id: 191, n: 'rope and grapple' },
              { id: 1124, n: 'bone key' }
            ]
          }),
          JSON.stringify({ m: 1, r: 1, n: 'Only Room', x: {} })
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  it('joins the sheet, the roster and the pack to what the router prices', async () => {
    const world = tabled();
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false,
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);

    // The sheet, which names the class and the race in the realm's own words.
    socket.write(
      'Name: Festus Marcus                    Lives/CP:      9/1\r\n' +
        'Race: Kang        Exp: 792666          Perception:     62\r\n' +
        'Class: Paladin    Level: 10            Stealth:         0\r\n' +
        'Hits:   148/148   Armour Class:  46/5  Thievery:        0\r\n' +
        'Mana:     5/26    Spellcasting: 66     Traps:           0\r\n'
    );
    // The status line is what closes a block, exactly as it does on the wire.
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.race === 'Kang');

    // The pack, and the keys, which the server prints as two listings.
    socket.write(
      'You are carrying rope and grapple, 6 torch.\r\n' +
        'You have the following keys: bone key.\r\n' +
        'Wealth: 47000 copper farthings\r\n' +
        'Encumbrance: 1744/4128 - Medium [42%]\r\n'
    );
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.inventory.keys.length === 1);

    // The roster, which is the only place the character's own standing appears.
    socket.write(
      '         Current Adventurers\r\n' +
        '         ===================\r\n' +
        '\r\n' +
        '    Good Festus Marcus         -  Squire \r\n'
    );
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.online.length > 0);

    const traveller = manager.travellerNow(manager.character);
    expect(traveller.classId).toBe(3);
    expect(traveller.raceId).toBe(13);
    expect(traveller.alignment).toBe('Good');
    // Both listings, and only the names this realm can place: `6 torch` is not
    // in its item table and says nothing rather than guessing a row.
    expect(traveller.keys?.slice().sort((a, b) => a - b)).toEqual([191, 1124]);
    // And that the list is an answer rather than a silence, which is what lets
    // the router treat a missing item as a wall.
    expect(traveller.packKnown).toBe(true);
    expect(manager.character.inventory.listedAt).not.toBeNull();
    // A Kang's race row is ImmuPoison 100, which a poison-typed room spell's damage is 0 at.
    expect(traveller.ward).toMatchObject({ poisonImmune: true, poisonProof: true });
  });

  /*
   * And the negative, which is the state every session starts in: nothing has
   * been read, so every one of them is *nobody has said* — which the router
   * discourages and never prunes.
   */
  it('says nothing about a character nothing has been read for', async () => {
    const world = tabled();
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false,
        onEnterRealm: [],
        rules: []
      }
    });
    const traveller = manager.travellerNow(manager.character);
    expect(traveller.classId).toBeNull();
    expect(traveller.raceId).toBeNull();
    expect(traveller.alignment).toBeNull();
    expect(traveller.ward).toMatchObject({ poisonImmune: false, poisonProof: false });
    expect(traveller.keys).toEqual([]);
    /*
     * And the empty pack is a **silence**, not a claim. This is the state every
     * session starts in, and it is the one an `items: []` alone cannot tell
     * from a character genuinely carrying nothing — get it backwards and the
     * 157 exits gated on a rope shut against everybody who has never typed `i`.
     */
    expect(traveller.packKnown).toBe(false);
  });

  /*
   * And which of the two door skills the walker will spend: it picks only
   * under Auto-Pick Locks and bashes only under Auto-Bash Doors, so a route
   * planned on a switched-off skill walks up to a door and stops there. The
   * lap's traveller is the same statement, so a leg is priced alike.
   */
  it('tells the router which door skills the walker may use', () => {
    const world = tabled();
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false,
        onEnterRealm: [],
        rules: [],
        movement: { ...DEFAULT_CONFIG.automation.movement, pickLocks: false, bashDoors: true }
      }
    });
    const forcing = { pick: false, bash: true, search: true, levers: true, disarm: true };
    expect(manager.travellerNow(manager.character).forcing).toEqual(forcing);
    expect(manager.lap.lapTraveller(manager.character).forcing).toEqual(forcing);
  });

  /*
   * 2026-10-01: the trainer routes a plan prices are kept while this stays
   * the same, so it is the whole traveller, the sets included, but the copper
   * and the buffs, which move on every kill and cast.
   */
  it('says what decides where a route can go in one key that moves with the traveller', () => {
    const { sink } = collect();
    manager = build(sink, { world: tabled() });
    const errands = manager['errands'];
    const base = manager.character;
    const state = { ...base, inventory: { ...base.inventory, wealth: 10 } };
    const key = errands.reachKey(state);
    expect(errands.reachKey(state)).toBe(key);
    // Copper that pays no toll it did not pay before moves nothing.
    expect(errands.reachKey({ ...state, inventory: { ...state.inventory, wealth: 11 } })).toBe(key);
    // Nor does an item no exit asks for (2026-10-02: a staff bought every 12 s).
    expect(errands.reachKey({ ...state, inventory: { ...state.inventory, rows: [999_999] } })).toBe(
      key
    );
    // Nor a room run from, which only a trip's route goes round (todo 19).
    errands.shun('1/2');
    expect(errands.reachKey(state)).toBe(key);
    expect(errands.reachKey({ ...state, progress: { ...state.progress, level: 31 } })).not.toBe(
      key
    );
  });

  /*
   * 2026-10-06: a hidden exit wanting several items states each on an action,
   * and only the first was in the key, so carrying the pearl (Paradigm's
   * 17/3042) moved nothing and a kept sweep or trainer route stayed shut.
   */
  it('moves the key for every item a way asks for, not only the first', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-gates-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const action = (item: number): object => ({
      say: ['put it in hole'],
      item,
      at: { map: 1, room: 1 }
    });
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({
            v: 23,
            source: 'test',
            rooms: 2,
            generatedAt: 'x',
            items: [
              { id: 1921, n: 'diamond' },
              { id: 1923, n: 'pearl' }
            ]
          }),
          JSON.stringify({
            m: 1,
            r: 1,
            n: 'Shadowy Passage',
            x: {
              n: {
                m: 1,
                r: 2,
                i: 'Hidden/Needs 2 Actions, any order',
                a: [action(1921), action(1923)]
              }
            }
          }),
          JSON.stringify({ m: 1, r: 2, n: 'Beyond', x: {} })
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    const { sink } = collect();
    manager = build(sink, { world });
    const errands = manager['errands'];
    const base = manager.character;
    const key = errands.reachKey(base);
    expect(errands.reachKey({ ...base, inventory: { ...base.inventory, rows: [1921] } })).not.toBe(
      key
    );
    expect(errands.reachKey({ ...base, inventory: { ...base.inventory, rows: [1923] } })).not.toBe(
      key
    );
  });

  /*
   * And the ways and places routes keep out of (todo 806), from the file, with
   * nothing allowed: only a route the player chose on the panel may cross one,
   * and never a lap's leg.
   */
  /*
   * A way through what the player keeps out of is walked only once they have
   * picked it over the way round (todo 806, on review): the palette's *Go to*
   * walked the way through unasked. The panel takes `keptOut` off the way it
   * walks; anything still carrying it is a choice nobody made.
   */
  it('refuses to walk a way through what is kept out of that nobody chose', () => {
    const world = tabled();
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false,
        onEnterRealm: [],
        rules: []
      }
    });
    const round: Route = { steps: [], cost: 0, blocked: true };
    const through: Route = {
      steps: [
        {
          from: '1/1',
          to: '3/1',
          direction: 'portal',
          command: 'go vortex',
          name: 'Black Wasteland',
          requirement: null,
          dark: false,
          keptOut: 'vortex'
        }
      ],
      cost: 1,
      blocked: false,
      keptOut: { words: ['vortex'], round }
    };
    expect(manager.walkPlan(through)).toEqual({ refused: expect.stringContaining('vortex') });
    expect(manager.moves.collectThenWalk([{ id: 1, name: 'rope' }], through)).toContain('vortex');
  });

  it('tells the router what to keep out of', () => {
    const world = tabled();
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false,
        onEnterRealm: [],
        rules: [],
        movement: { ...DEFAULT_CONFIG.automation.movement, keepOutOf: ['vortex'] }
      }
    });
    expect(manager.travellerNow(manager.character).keepOut).toEqual({
      words: ['vortex'],
      allowed: []
    });
    expect(manager.lap.lapTraveller(manager.character).keepOut).toEqual({
      words: ['vortex'],
      allowed: []
    });
  });
});

/*
 * A lap walks the shortest way to its next stop, whatever waits on it
 * (2026-09-18). On bearfather a four-step leg to Dark Alley 1/1167 was planned
 * as 146 steps round a lair priced past half the health left — down a manhole
 * and through the Crumbling Tunnels, which nothing priced — and the lap died
 * there. The monsters on a loop are what it is walked for.
 */
describe('a lap walks the shortest way', () => {
  /** North through the den is two steps; round by the tunnels is four. */
  const den = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-lap-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Cave Mouth', x: { n: { m: 1, r: 2 }, e: { m: 1, r: 4 } } },
      {
        m: 1,
        r: 2,
        n: 'Troll Den',
        x: { s: { m: 1, r: 1 }, n: { m: 1, r: 3 } },
        lair: '(Max 2): 7,'
      },
      { m: 1, r: 3, n: 'Far Gallery', x: { s: { m: 1, r: 2 }, e: { m: 1, r: 6 } } },
      { m: 1, r: 4, n: 'Side Tunnel', x: { w: { m: 1, r: 1 }, n: { m: 1, r: 5 } } },
      { m: 1, r: 5, n: 'Damp Tunnel', x: { s: { m: 1, r: 4 }, n: { m: 1, r: 6 } } },
      { m: 1, r: 6, n: 'Upper Tunnel', x: { s: { m: 1, r: 5 }, w: { m: 1, r: 3 } } }
    ];
    const header = {
      v: 32,
      source: 'test',
      rooms: rooms.length,
      generatedAt: 'x',
      mobs: [
        {
          n: 'cave troll',
          hp: 500,
          i: [7],
          d: 'h',
          ac: 50,
          xp: 1000,
          pf: [{ a: [[1, 1, 200, 40, 80, 250, 0]], c: [] }]
        }
      ]
    };
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [JSON.stringify(header), ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** In the realm, placed by `rm`'s answer, with a reader for what reached the wire. */
  async function standingIn(
    location: string,
    walk: Partial<AutomationConfig['walk']> = {}
  ): Promise<{ world: WorldGraph; socket: net.Socket; wire: () => string }> {
    const world = den();
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        walk: { ...DEFAULT_CONFIG.automation.walk, ...walk },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('Health: 20/20 [100%]\r\n');
    socket.write('[HP=20]:' + PROMPT_REPAINT);
    socket.write(location);
    await until(() => manager!.character.room.number !== null);
    return { world, socket, wire: () => Buffer.concat(chunks).toString('latin1') };
  }

  it('goes through the lair a route the player asked for would go round', async () => {
    const { world, wire } = await standingIn(
      'Location:            1,1\r\nCave Mouth\r\nObvious exits: north, east\r\n'
    );

    // Positive control: priced as a person's route is, the den is walked round.
    const priced = world.route('1/1', '1/3', manager!.travellerNow(manager!.character));
    expect(priced.steps.map((step) => step.command)).toEqual(['e', 'n', 'n', 'w']);

    expect(
      manager!.loops.start(
        { name: 'lap', stops: [{ room: 'Far Gallery' }, { room: 'Cave Mouth' }] },
        manager!.character
      )
    ).toBeNull();
    await until(() => /\b[ne]\r\n/.test(wire()));
    expect(wire()).toMatch(/\bn\r\n/);
    expect(wire()).not.toMatch(/\be\r\n/);
  });

  /*
   * And the resume measures the wander the same way, or it quotes a detour the
   * leg will never take: from Far Gallery the lap's way to Cave Mouth is two
   * steps, one fewer than from the room it stopped in; priced, it is four.
   */
  it('measures a stopped lap’s wander by the way it will walk', async () => {
    const { socket, wire } = await standingIn(
      'Location:            1,6\r\nUpper Tunnel\r\nObvious exits: south, west\r\n',
      { resumeAskSteps: 0 }
    );
    // Started mid-fight, so the lap waits and sends nothing: stopped in Upper
    // Tunnel, heading for Cave Mouth.
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    expect(
      manager!.loops.start(
        { name: 'lap', stops: [{ room: 'Cave Mouth' }, { room: 'Far Gallery' }] },
        manager!.character
      )
    ).toBeNull();
    manager!.stopMoving();
    socket.write('*Combat Off*\r\n');
    await until(() => !manager!.character.inCombat);

    manager!.send('w\r');
    await until(() => /\bw\r\n/.test(wire()));
    socket.write('Far Gallery\r\nObvious exits: south, east\r\n');
    await until(() => manager!.character.room.number === 3);

    expect(manager!.startMoving(null, null)).toEqual({ started: true });
    await until(() => /\bs\r\n/.test(wire()));
  });
});

/*
 * Todo 19 (2026-10-03_10-53-22_festus.mudcap.jsonl t=9448825): Festus ran from
 * a fat blood skeleton in 17/20 on the leg 7000 → 18 of the Overgrown Forest
 * Trail loop, and for fifteen minutes every lap went round 17/20 by the hidden
 * `go path` exits, off the loop, into wandering monsters. A lap's leg is the
 * same every lap; only a trip goes round a room run from.
 */
describe('a lap keeps its way after a run', () => {
  /** 7000 se 20 s 19 w 18 is the loop's way; 7000 n 51 w 50 n 49 w 16 sw 18 goes round. */
  const trail = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-trail-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const to = (r: number): { m: number; r: number } => ({ m: 17, r });
    const rooms = [
      { m: 17, r: 7000, n: 'Trail Bend', x: { se: to(20), n: to(51) } },
      { m: 17, r: 20, n: 'Overgrown Forest Trail', x: { nw: to(7000), s: to(19) } },
      { m: 17, r: 19, n: 'Overgrown Trail', x: { n: to(20), w: to(18) } },
      { m: 17, r: 18, n: 'Trail End', x: { e: to(19), ne: to(16) } },
      { m: 17, r: 51, n: 'Forest Trail', x: { s: to(7000), w: to(50) } },
      { m: 17, r: 50, n: 'Dirt Path', x: { e: to(51), n: to(49) } },
      { m: 17, r: 49, n: 'Forest Path', x: { s: to(50), w: to(16) } },
      { m: 17, r: 16, n: 'Forest Edge', x: { e: to(49), sw: to(18) } }
    ];
    const header = { v: 32, source: 'test', rooms: rooms.length, generatedAt: 'x', mobs: [] };
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [JSON.stringify(header), ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  it('walks its own leg through the room run from, while a trip goes round it', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      world: trail(),
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');
    socket.write('Health: 20/20 [100%]\r\n');
    socket.write('[HP=20]:' + PROMPT_REPAINT);
    socket.write(
      'Location:            17,7000\r\nTrail Bend\r\nObvious exits: north, southeast\r\n'
    );
    await until(() => manager!.character.room.number === 7000);
    const errands = manager['errands'];
    errands.shun('17/20');

    // Positive control: the run is live, and a trip goes round 17/20 and says so.
    const trip = errands.planFromHere('17/18', {}, 'trip');
    expect(typeof trip === 'string' ? trip : trip.steps.map((step) => step.command)).toEqual([
      'n',
      'w',
      'n',
      'w',
      'sw'
    ]);
    expect(notices.some((notice) => notice.includes('Overgrown Forest Trail'))).toBe(true);

    expect(
      manager.loops.start(
        { name: 'trail', stops: [{ room: 'Trail End' }, { room: 'Trail Bend' }] },
        manager.character
      )
    ).toBeNull();
    await until(() => /\b(se|n)\r\n/.test(wire()));
    expect(wire()).toMatch(/\bse\r\n/);
    expect(wire()).not.toMatch(/\bn\r\n/);
  });
});

/**
 * A socket that is open is not a connection that is alive.
 *
 * The rule and its arithmetic are `LinkWatch.test.ts`'s; what is asserted here
 * is the wiring nothing else can prove: that the deadline reaches the real
 * socket, and that the close it produces arrives as a **loss** — which is the
 * only kind `Reconnect` dials back. The fake host here never answers anything,
 * which is precisely the failure being reproduced.
 */
describe('SessionManager dead link', () => {
  /** Short enough for a test; the shipped fifteen seconds is pinned elsewhere. */
  function silentFor(ms: number): void {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      reconnect: { ...DEFAULT_INTERNAL.tuning.reconnect, silentForMs: ms }
    });
  }

  it('hangs up a command that goes unanswered, as a loss', async () => {
    const { sink, notices, drops } = collect();
    silentFor(60);
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await client();

    manager.send('who\r\n');

    await until(() => drops.length > 0);
    // `null`, not a stand-down: nobody typed their way out, the link died.
    expect(drops).toEqual([null]);
    expect(notices.some(composes('session.connection.deadLink'))).toBe(true);
    expect(manager.state.phase).toBe('closed');
    // This client hung up; the far end closed nothing.
    expect(notices).toContain(t('session.connection.hungUp'));
    expect(notices).not.toContain(t('session.connection.closedByRemote'));
  });

  /*
   * 2026-09-18: every line after the close re-armed the clock, and the
   * console repeated the dead-link sentence every 45 seconds for seven hours.
   */
  it('owes nothing for a line sent after the socket has gone', async () => {
    const { sink, notices, drops } = collect();
    silentFor(60);
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    // The arbiter takes a card's ask while the socket is up and the character is in the realm…
    expect(manager.ask('rm')).toBe(true);
    manager.send('who\r\n');
    await until(() => drops.length > 0);
    const dead = (): number => notices.filter(composes('session.connection.deadLink')).length;
    expect(dead()).toBe(1);
    // …and refuses one once it has gone, rather than filing it as sent.
    expect(manager.ask('rm')).toBe(false);

    manager.send('\r');
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(dead()).toBe(1);
  });

  it('is answered by the server saying anything at all', async () => {
    const { sink, drops, lines } = collect();
    silentFor(120);
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();

    manager.send('who\r\n');
    socket.write('nobody is here\r\n');

    // The positive control: the line landed, so the clock was reset by a byte
    // that arrived rather than by the deadline never having been armed.
    await until(() => lines.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(drops).toEqual([]);
    expect(manager.state.phase).toBe('connected');
  });

  /**
   * The way in, against a realm that stops after echoing the password, as
   * Paradigm did at 00:27:20 on 2026-10-06 and then said nothing for seven
   * hours (`logs/2026-10-06_00-27-14_rayzor.mudcap.jsonl`). The echo answers
   * the bytes, so only the prompt owed after it can notice.
   */
  async function loggingIn(sink: SessionSink): Promise<{ socket: net.Socket; heard: string[] }> {
    manager = build(sink, {
      automation: { ...DEFAULT_CONFIG.automation, enabled: false, onEnterRealm: [], rules: [] },
      login: {
        enabled: true,
        learn: false,
        username: 'vaelor',
        password: 'secret',
        steps: [
          { when: 'Please enter your username', send: '{user}' },
          { when: 'Please enter your password', send: '{password}' }
        ]
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const heard: string[] = [];
    socket.on('data', (chunk: Buffer) => heard.push(...chunk.toString('latin1').split('\r\n')));
    socket.write('Please enter your username or "new": ');
    await until(() => heard.includes('vaelor'));
    socket.write('vaelor\r\nPlease enter your password: ');
    await until(() => heard.includes('secret'));
    return { socket, heard };
  }

  /** Above the quiet period (`IDLE_FLUSH_MS`) a prompt waits before it is read. */
  const WAY_IN_MS = 600;

  it('hangs up a login that gets no further than the echo, as a loss', async () => {
    const { sink, notices, drops } = collect();
    silentFor(WAY_IN_MS);
    const { socket } = await loggingIn(sink);
    socket.write('********\r\n');

    await until(() => drops.length > 0);
    expect(drops).toEqual([null]);
    expect(notices.some(composes('session.connection.loginStalled'))).toBe(true);
    expect(notices.some(composes('session.connection.deadLink'))).toBe(false);
    expect(notices).toContain(t('session.connection.hungUp'));
  });

  it('lets a login that keeps answering into the realm', async () => {
    const { sink, drops } = collect();
    silentFor(WAY_IN_MS);
    const { socket } = await loggingIn(sink);
    socket.write('********\r\n[HP=100/MA=50]:');

    // The positive control: the statline was read, so the way in is over.
    await until(() => manager!.character.phase === 'in-game');
    await new Promise((resolve) => setTimeout(resolve, WAY_IN_MS + 200));
    expect(drops).toEqual([]);
    expect(manager!.state.phase).toBe('connected');
  });

  it('does not arm on a half-typed line', async () => {
    const { sink, drops, raw } = collect();
    silentFor(60);
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const typed: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => typed.push(chunk));

    // A server doing its own echo answers nothing until Enter, so somebody who
    // started typing and walked away must not be hung up on.
    manager.send('wh');

    await until(() => Buffer.concat(typed).toString('latin1') === 'wh');
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(drops).toEqual([]);
    expect(raw).toEqual([]);
    expect(manager.state.phase).toBe('connected');
  });
});

/**
 * What a `search` turns up, written down against the room it was in.
 *
 * Driven through the real socket like everything else here, because the fact
 * being asserted is a *sequence*: the room has to resolve before the search
 * answers, or the find has no room to be written against — and that ordering is
 * exactly what a mocked tracker would paper over.
 */
describe('SessionManager finds', () => {
  /** A find log with nothing in it, and a record of what reached it. */
  function log(): {
    finds: RealmFinds;
    rows: Array<Sighting & { room: string }>;
    searches: string[];
  } {
    const rows: Array<Sighting & { room: string }> = [];
    const searches: string[] = [];
    const row = (sighting: Sighting & { room: string }): Find => ({
      ...sighting,
      seen: 1,
      hits: 1,
      searched: searches.filter((room) => room === sighting.room).length,
      rarity: isCash(sighting) ? null : { rarity: 'unknown', hours: null }
    });
    return {
      rows,
      searches,
      finds: {
        search: (room, found) => {
          searches.push(room);
          const fresh = found.map((sighting) => ({ ...sighting, room }));
          rows.push(...fresh);
          return fresh.map(row);
        },
        forget: () => false,
        get all() {
          return rows.map(row);
        }
      }
    };
  }

  /** Puts the character in a room the realm can place, with the world loaded. */
  async function standing(sink: SessionSink, finds: RealmFinds): Promise<net.Socket> {
    manager = build(sink, {
      automation: { ...DEFAULT_CONFIG.automation, enabled: false, onEnterRealm: [], rules: [] },
      finds
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(
      'Newhaven, Village Entrance\r\n' +
        'Obvious exits: north\r\n' +
        '[HP=100/MA=50]:rm\r\n' +
        'Location: 1,2140\r\n' +
        '[HP=100/MA=50]:'
    );
    await until(() => manager!.character.room.map !== null);
    return socket;
  }

  it('writes down what a search turned up, in the room it was in', async () => {
    const { sink, notices } = collect();
    const { finds, rows } = log();
    const socket = await standing(sink, finds);

    manager!.send('search\r');
    socket.write('You notice 4 copper farthings, scroll of minor healing here.\r\n[HP=100/MA=50]:');

    await until(() => rows.length >= 2);
    expect(rows.map((row) => row.name)).toContain('scroll of minor healing');
    // Cash carries its worth in copper and a thing does not: that is the field
    // the alert asks about and the one the card draws money with.
    const cash = rows.find((row) => row.copper !== null);
    expect(cash?.copper).toBe(4);
    // The coins as the search counted them, which is what the card draws.
    expect(cash?.coins).toEqual({ runic: 0, platinum: 0, gold: 0, silver: 0, copper: 4 });
    expect(rows.every((row) => row.room === '1/2140')).toBe(true);
    // Recorded, not announced: the rows above are the positive control, written
    // in the same call that once raised a notice per find.
    expect(notices.some((notice) => notice.includes('scroll of minor healing'))).toBe(false);
  });

  it('counts a search that found nothing, and not one asked of an exit', async () => {
    const { sink, lines } = collect();
    const { finds, rows, searches } = log();
    const socket = await standing(sink, finds);
    const heard: Buffer[] = [];
    socket.on('data', (chunk) => heard.push(chunk));
    /*
     * One exchange at a time, as the realm has them: the slot a bare search
     * arms is armed by the send, so an answer written before its command is on
     * the wire, or a command sent before the last answer is read, is a search
     * the classifier cannot pair.
     */
    const ask = async (command: string, answer: string): Promise<void> => {
      const before = Buffer.concat(heard).length;
      manager!.send(`${command}\r`);
      await until(() => Buffer.concat(heard).subarray(before).toString('latin1').includes(command));
      socket.write(`${answer}\r\n[HP=100/MA=50]:`);
      await until(() => lines.some((line) => line.text.startsWith(answer)));
    };

    await ask('search north', 'You notice nothing different to the north.');
    await ask('search', 'Your search revealed nothing.');
    await ask('search', 'You notice a rusty key here.');

    // The find is the positive control: once it is written, both answers
    // before it have been read, and only the bare search's was counted.
    await until(() => rows.length >= 1);
    expect(searches).toEqual(['1/2140', '1/2140']);
  });

  it('writes nothing down for a room it cannot place', async () => {
    const { sink } = collect();
    const { finds, rows } = log();
    manager = build(sink, {
      automation: { ...DEFAULT_CONFIG.automation, enabled: false, onEnterRealm: [], rules: [] },
      finds
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    // A room, but no `Location:` — so the client is standing somewhere it is
    // guessing at, and a row nobody can walk back to is worse than none.
    socket.write('Somewhere\r\nObvious exits: north\r\n[HP=100/MA=50]:');
    await until(() => manager!.character.phase === 'in-game');

    manager.send('search\r');
    socket.write('You notice a rusty key here.\r\n[HP=100/MA=50]:');

    /*
     * The positive control: the find *was* read, and the room *was* refused.
     * Asserting the absence alone would pass equally well on a search the
     * client never classified.
     */
    await until(() => manager!.character.room.hidden.length > 0);
    expect(manager.character.room.map).toBeNull();
    expect(rows).toEqual([]);
  });
});

/**
 * One play button and one stop button.
 *
 * A character is routing, looping or stopped (`src/shared/movement.ts`), and
 * the three things this asserts are the three the shape was changed for: stop
 * keeps what it stopped, play picks it back up from wherever the character now
 * is, and play asks first when "wherever it now is" is a long way off.
 */
describe('SessionManager shops', () => {
  it("writes down a counter's list against the room it was typed in", async () => {
    const { sink } = collect();
    const kept: Shelf[] = [];
    const pushed: Shelf[][] = [];
    const shops: RealmShops = {
      stock: (shelf) => kept.push(shelf),
      get all() {
        return kept;
      }
    };
    manager = build(
      { ...sink, shops: (shelves) => pushed.push(shelves) },
      {
        automation: { ...DEFAULT_CONFIG.automation, enabled: false, onEnterRealm: [], rules: [] },
        shops
      }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(
      'Newhaven, Village Entrance\r\n' +
        'Obvious exits: north\r\n' +
        '[HP=100/MA=50]:rm\r\n' +
        'Location: 1,2140\r\n' +
        '[HP=100/MA=50]:'
    );
    await until(() => manager!.character.room.map !== null);

    manager.send('list\r');
    socket.write(
      'The following items are for sale here:\r\n\r\n' +
        'Item                          Quantity    Price\r\n' +
        '------------------------------------------------------\r\n' +
        "shortbow                      25          20 gold crowns (You can't use)\r\n" +
        'quarterstaff                  31           Free\r\n' +
        '[HP=100/MA=50]:'
    );

    await until(() => kept.length > 0);
    const shelf = kept[kept.length - 1]!;
    expect(shelf.room).toBe('1/2140');
    expect(shelf.items.map((item) => [item.name, item.quantity, item.price, item.note])).toEqual([
      ['shortbow', 25, '20 gold crowns', "You can't use"],
      ['quarterstaff', 31, 'Free', null]
    ]);
    // Once per list: the header line is not a second write.
    expect(kept).toHaveLength(1);
    expect(pushed).toHaveLength(1);
  });
});

describe('starting and stopping a movement', () => {
  /** Forty rooms in a line, `1/1` at the south end and `1/40` at the north. */
  const corridor = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-moving-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = Array.from({ length: 40 }, (_unused, index) => {
      const r = index + 1;
      return {
        m: 1,
        r,
        // Two rooms share a name, as thirteen are called Town Gates.
        n: r === 25 || r === 27 ? 'Town Gates' : `Room ${r}`,
        x: {
          ...(r < 40 ? { n: { m: 1, r: r + 1 } } : {}),
          ...(r > 1 ? { s: { m: 1, r: r - 1 } } : {})
        }
      };
    });
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: rooms.length, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** In the realm at the north end of the corridor. */
  async function atTheNorthEnd(automation: AutomationConfig = quiet): Promise<{
    socket: net.Socket;
    world: WorldGraph;
    notices: string[];
  }> {
    const world = corridor();
    const { sink, notices } = collect();
    manager = build(sink, { world, automation });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    socket.write('Location:            1,40\r\nRoom 40\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 40);
    return { socket, world, notices };
  }

  /**
   * Puts the character somewhere else without walking it there. The exits are
   * the room's own: a nameless block printing one the room lacks is not kept
   * as that room (todo 151).
   */
  async function standIn(socket: net.Socket, room: number): Promise<void> {
    const exits = [room > 1 ? 'south' : null, room < 40 ? 'north' : null].filter(Boolean);
    socket.write(
      `Location:            1,${room}\r\nRoom ${room}\r\nObvious exits: ${exits.join(', ')}\r\n`
    );
    await until(() => manager!.character.room.number === room);
  }

  it('picks a stopped route back up from where the character is standing', async () => {
    const { socket, world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
    manager!.stopMoving();
    expect(manager!.walker.progress.status).toBe('stopped');

    // One step of it was walked by hand, so the route it picks back up is one
    // step shorter than the one it stopped: planned afresh, never replayed.
    await standIn(socket, 39);
    expect(manager!.startMoving(null, null)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 1 });
  });

  /*
   * The length of the route is not the question — how much *further away* the
   * character is than when it stopped is. A route somebody stopped at the top
   * of and never left must never ask, however long it is.
   */
  it('asks nothing about a long route the character has not wandered off', async () => {
    const { world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/1'))).toBeNull();
    expect(manager!.walker.progress.total).toBe(39);
    manager!.stopMoving();
    expect(manager!.startMoving(null, null)).toEqual({ started: true });
  });

  it('asks before walking a wandered character back to its route', async () => {
    const { socket, world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
    manager!.stopMoving();
    // Thirty-seven steps from the two it still owed: thirty-five further away
    // than it was, over the thirty `resumeAskSteps` allows.
    await standIn(socket, 1);
    expect(manager!.startMoving(null, null)).toEqual({
      confirm: { kind: 'route', name: 'Room 38', steps: 35 }
    });
    // Nothing was sent on the strength of a question.
    expect(manager!.walker.progress.status).toBe('stopped');

    expect(manager!.startMoving(null, 35)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 37 });
  });

  /*
   * A plan is drawn from where the character stood when it was drawn, and a
   * lap, a party leader or a retreat moves it between the drawing and the
   * press. `Walker.start` refuses such a plan — its first step leaves a room
   * the character is not in — and that refusal used to be the whole answer,
   * which left the panel's only button having just failed and no way forward
   * but drawing the same plan again by hand. It is drawn again here instead.
   */
  it('redraws a plan the character strayed a few rooms from, and walks it', async () => {
    const { socket, world, notices } = await atTheNorthEnd();
    const plan = world.route('1/40', '1/30');
    expect(plan.steps).toHaveLength(10);

    // Five rooms down the corridor: inside the ten `replanDriftSteps` allows,
    // and the way on from here asks for nothing the old way did not.
    await standIn(socket, 35);
    expect(manager!.walkPlan(plan)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({
      status: 'walking',
      total: 5,
      stoppedShort: false,
      arrivalAt: null
    });
    // Said out loud: the steps walked are not the steps that were read.
    expect(notices.some(composes('session.walk.replanned'))).toBe(true);
  });

  /*
   * And a character that has gone a long way is asked about rather than walked:
   * the way from twenty rooms along is another journey, and what the reader
   * gets back is the plan itself, to read and press again.
   */
  it('answers with the new plan when the character has strayed a long way', async () => {
    const { socket, world } = await atTheNorthEnd();
    const plan = world.route('1/40', '1/30');
    await standIn(socket, 20);

    const answer = manager!.walkPlan(plan);
    expect(answer).toMatchObject({ replanned: { wandered: 20, demands: [] } });
    // Nothing was sent on the strength of a question.
    expect(manager!.walker.progress.status).toBe('idle');

    expect('replanned' in answer).toBe(true);
    const redrawn = (answer as { replanned: { route: Route } }).replanned.route;
    expect(manager!.walkPlan(redrawn)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 10 });
  });

  /*
   * Todo 157: *Stop before entering* hands in the way one short and the room
   * it stops before. A redraw is drawn to that room, and handed back whole for
   * the panel's toggle to trim once; drawn to the room before, the next press
   * trimmed it again and stopped two short.
   */
  it('redraws a stop-short plan to its destination and hands it back whole', async () => {
    const { socket, world } = await atTheNorthEnd();
    const short = stoppedBefore(world.route('1/40', '1/30'));
    await standIn(socket, 20);

    const answer = manager!.walkPlan(short);
    expect('replanned' in answer).toBe(true);
    const redrawn = (answer as { replanned: { route: Route } }).replanned.route;
    expect(redrawn.steps.at(-1)?.to).toBe('1/30');
    expect(manager!.walker.progress.status).toBe('idle');

    // The panel's next press: trimmed once, and walked to Room 31.
    expect(manager!.walkPlan(stoppedBefore(redrawn))).toEqual({
      started: true
    });
    // And the walk says it stops short, for its arrival's notification.
    expect(manager!.walker.progress).toMatchObject({
      status: 'walking',
      total: 9,
      stoppedShort: true
    });
  });

  it('walks a stop-short plan redrawn quietly to the room before', async () => {
    const { socket, world } = await atTheNorthEnd();
    await standIn(socket, 35);
    const short = stoppedBefore(world.route('1/40', '1/30'));
    expect(manager!.walkPlan(short)).toEqual({ started: true });
    // Room 35 to Room 31: four steps, not the five into Room 30.
    expect(manager!.walker.progress).toMatchObject({
      status: 'walking',
      total: 4,
      stoppedShort: true
    });
  });

  /*
   * Todo 03: automation turned off to log a hurt character back in, then a
   * room picked to run to. The press turns it back on, read back before the
   * first step, so the step goes out now.
   */
  it('turns automation back on to walk a route the player pressed', async () => {
    const world = corridor();
    const { sink, notices } = collect();
    const switched: boolean[] = [];
    manager = build(
      {
        ...sink,
        switchAutomationNow: (name, on) => {
          switched.push(on);
          if (name === 'automation') {
            manager!.configure({ ...quiet, enabled: on }, DEFAULT_CONFIG.connection.login);
          }
          return true;
        }
      },
      { world, automation: { ...quiet, enabled: false } }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    socket.write('Location:            1,40\r\nRoom 40\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 40);

    expect(manager.walkPlan(world.route('1/40', '1/38'))).toEqual({ started: true });
    expect(switched).toEqual([true]);
    expect(manager.walker.progress).toMatchObject({ status: 'walking', total: 2 });
    expect(notices.some(composes('session.walk.automationOn'))).toBe(true);
    await until(() => Buffer.concat(chunks).toString('latin1').includes('s\r\n'));
  });

  /* A plan drawn from where the character is standing is walked untouched. */
  it('leaves a plan that still starts here alone', async () => {
    const { world, notices } = await atTheNorthEnd();
    expect(manager!.walkPlan(world.route('1/40', '1/38'))).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 2 });
    expect(notices.some(composes('session.walk.replanned'))).toBe(false);
  });

  /*
   * Festus on OCI, 2026-11-21: Cretin had died the day before, dropped out of
   * the party and sent `@wait (HP's too low)` with nothing moving, and never
   * sent `@ok`. That wait was still kept when Grogu was knocked flat on a
   * route, so Grogu's `@ok` printed "Grogu is ready." and the route stayed
   * stopped until Stop and Play were pressed. The corridor's rooms are named
   * with digits, which no room name carries, so each is placed by `rm`'s line.
   */
  it("walks a route on at a held member's @ok, after another member's @wait that stopped nothing", async () => {
    const paces: AutomationConfig['remotes']['players'][string] = {
      allow: ['wait', 'held', 'ok'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    };
    const { socket, world, notices } = await atTheNorthEnd({
      ...quiet,
      remotes: { ...quiet.remotes, enabled: true, players: { cretin: paces, grogu: paces } }
    });
    const prompt = '[HP=100/MA=50]:' + PROMPT_REPAINT;
    const said = (key: 'followerWait' | 'followerReady', from: string): boolean =>
      notices.includes(t(`automation.remotes.${key}`, { from }));

    socket.write("Cretin telepaths: @wait (HP's too low)\r\n" + prompt);
    await until(() => said('followerWait', 'Cretin'));

    expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
    const room = 'Room 39\r\nAlso here: Grogu.\r\nObvious exits: north, south\r\n';
    const placed = 'Location:            1,39\r\n' + prompt;
    socket.write(room + '*Combat Engaged*\r\n' + prompt + placed);
    await until(() => manager!.character.room.number === 39 && manager!.character.inCombat);
    socket.write("Grogu telepaths: @wait (can't move)\r\n" + prompt);
    await until(() => manager!.walker.progress.status === 'stopped');
    socket.write('Grogu telepaths: @held\r\n' + prompt);
    socket.write('*Combat Off*\r\n' + prompt + room + prompt + placed);
    await until(() => manager!.character.inCombat === false);

    socket.write('Grogu telepaths: @ok\r\n' + prompt);
    await until(() => said('followerReady', 'Grogu'));
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', destination: 'Room 30' });
  });

  /*
   * A lap's leg is short only once the lap is being walked: the first leg of a
   * lap across the realm is a journey. So the lap measures what the route
   * measures — how much further away the character is than when it stopped —
   * and a lap stopped for a breath and started again from the same room asks
   * nothing, however far its leg still had to go (todo 03).
   */
  it('asks nothing about a long leg the character has not wandered off', async () => {
    await atTheNorthEnd();
    expect(
      manager!.loops.start(
        { name: 'lap', stops: [{ room: 'Room 1' }, { room: 'Room 2' }] },
        manager!.character
      )
    ).toBeNull();
    // Thirty-nine steps to the first stop, well past the thirty `resumeAskSteps`
    // allows, and every one of them the lap's own business.
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 39 });

    manager!.stopMoving();
    expect(manager!.startMoving('lap', null)).toEqual({ started: true });
    expect(manager!.loops.progress.status).toBe('running');
  });

  it('asks before walking a wandered character back to its lap', async () => {
    const { socket } = await atTheNorthEnd();
    expect(
      manager!.loops.start(
        { name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] },
        manager!.character
      )
    ).toBeNull();
    manager!.stopMoving();
    // Two steps from the stop it was heading for when it stopped, thirty-seven
    // from where the character has since been put: thirty-five further away.
    await standIn(socket, 1);
    expect(manager!.startMoving('lap', null)).toEqual({
      confirm: { kind: 'loop', name: 'lap', steps: 35 }
    });
    expect(manager!.loops.progress.status).toBe('stopped');

    expect(manager!.startMoving('lap', 35)).toEqual({ started: true });
    expect(manager!.loops.progress.status).toBe('running');
  });

  /*
   * A lap keeps its place through a stop, and the same play resumes it. The
   * name the picker holds is the lap already stopped, which is what makes it a
   * resume rather than a fresh start — a different name would start that one.
   */
  it('stops a lap and its leg together, and resumes the same lap', async () => {
    await atTheNorthEnd();
    expect(
      manager!.loops.start(
        { name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] },
        manager!.character
      )
    ).toBeNull();
    expect(manager!.walker.progress.status).toBe('walking');

    manager!.stopMoving();
    expect(manager!.loops.progress).toMatchObject({ status: 'stopped', name: 'lap', stop: 1 });
    expect(manager!.walker.progress.status).toBe('stopped');

    expect(manager!.startMoving('lap', null)).toEqual({ started: true });
    expect(manager!.loops.progress).toMatchObject({ status: 'running', name: 'lap', stop: 1 });
  });

  /*
   * One movement at a time. A route asked for while a lap runs used to start
   * both: `Walker.start` supersedes the leg silently, so the lap sat waiting
   * for a leg that was never coming and then read the route's arrival as its
   * own.
   */
  it('stops a running lap when the player asks for a route', async () => {
    const { world } = await atTheNorthEnd();
    manager!.loops.start(
      { name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] },
      manager!.character
    );
    expect(manager!.loops.progress.status).toBe('running');

    expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
    expect(manager!.loops.progress).toMatchObject({
      status: 'stopped',
      reason: t('session.loop.stoppedForRoute')
    });
    // And the lap is left where it was, for the play that picks it back up.
    expect(manager!.loops.progress.name).toBe('lap');
    expect(manager!.movement).toEqual({
      kind: 'route',
      moving: true,
      resumable: false,
      onTrack: true
    });
  });

  it('refuses play while the character is already moving', async () => {
    const { world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
    expect(manager!.startMoving(null, null)).toEqual({
      refused: t('session.move.alreadyMoving')
    });
  });

  it('refuses play when nothing has been walked at all', async () => {
    await atTheNorthEnd();
    expect(manager!.startMoving(null, null)).toEqual({
      refused: t('session.move.nothingToResume')
    });
  });

  /*
   * Agreeing to a journey is agreeing to *that* journey.
   *
   * `confirmed` is the figure the player was shown, not a flag: the prompt
   * sits open, the character is killed and reborn somewhere else, and *walk it
   * back* would otherwise be a blank cheque for a walk across the realm — the
   * exact sequence the prompt's own words describe.
   */
  it('asks again when the journey has grown since it was agreed to', async () => {
    const { socket, world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
    manager!.stopMoving();
    await standIn(socket, 5);
    const asked = manager!.startMoving(null, null);
    expect(asked).toMatchObject({ confirm: { steps: 31 } });

    // Further away than the figure that was agreed to: asked afresh, and
    // nothing walked on the strength of the old answer.
    await standIn(socket, 1);
    expect(manager!.startMoving(null, 31)).toEqual({
      confirm: { kind: 'route', name: 'Room 38', steps: 35 }
    });
    expect(manager!.walker.progress.status).toBe('stopped');
    // The figure it was actually shown walks it.
    expect(manager!.startMoving(null, 35)).toEqual({ started: true });
  });

  /*
   * A lap that was stopped keeps its place, so the walker is left holding the
   * leg it was walking — and that stopped route is the lap's own footwork.
   * Reported as a route it would take the card, and play would walk the leg
   * rather than resume the lap.
   */
  it('picks the lap back up rather than the leg it left stopped', async () => {
    await atTheNorthEnd();
    manager!.loops.start(
      { name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] },
      manager!.character
    );
    manager!.stopMoving();
    expect(manager!.walker.progress).toMatchObject({ status: 'stopped', asked: false });
    expect(manager!.movement).toEqual({
      kind: 'loop',
      moving: false,
      resumable: true,
      onTrack: false
    });
    expect(manager!.startMoving(null, null)).toEqual({ started: true });
    expect(manager!.loops.progress).toMatchObject({ status: 'running', name: 'lap' });
  });

  /*
   * And the other way round: a route the player asked for stopped the lap, so
   * when *it* stops the card has to go on reporting it. Drawn as the lap it
   * displaced, the route's reason would be unreadable and play would walk away
   * from where the player was going.
   */
  it('keeps reporting a route that displaced a lap, once it stops too', async () => {
    const { world } = await atTheNorthEnd();
    manager!.loops.start(
      { name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] },
      manager!.character
    );
    expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
    manager!.stopMoving();
    expect(manager!.movement).toEqual({
      kind: 'route',
      moving: false,
      resumable: true,
      onTrack: false
    });
    expect(manager!.walker.progress.asked).toBe(true);
  });

  /* Todo 15: `@stop` and `@rego`, the same Stop and Play on another player's word. */
  describe("on another player's word", () => {
    const granted: AutomationConfig = {
      ...quiet,
      remotes: {
        ...quiet.remotes,
        enabled: true,
        party: [],
        players: {
          brackle: {
            allow: ['stop', 'rego', 'loop', 'goto', 'comeback-room'],
            deny: [],
            allowAll: false,
            autoInvite: false,
            ...NO_PEER_GRANT
          }
        }
      },
      loops: [
        { name: 'Corridor: Middle Rooms', stops: [{ room: 'Room 20 1/20' }, { room: 'Room 22' }] },
        { name: 'Corridor: South Rooms', stops: [{ room: 'Room 2 1/2' }, { room: 'Room 4' }] }
      ]
    };

    it('stops a route, and walks it again from far away on @rego without asking', async () => {
      const { socket, world, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
      socket.write('Brackle telepaths: @stop\r\n');
      await until(() => manager!.walker.progress.status === 'stopped');
      expect(manager!.walker.progress.reason).toBe(personStop('Brackle'));
      await until(() => sent().includes('/Brackle {ok}'));

      // Thirty-five steps further away than it stopped: Play would ask first.
      await standIn(socket, 1);
      socket.write('Brackle telepaths: @rego\r\n');
      await until(() => manager!.walker.progress.status === 'walking');
      expect(manager!.walker.progress.total).toBe(37);
      await until(() => sent().split('/Brackle {ok}').length === 3);
      expect(notices).toContain(
        t('session.remotes.regoResumed', { who: 'Brackle', name: 'Room 38' })
      );
    });

    it('resumes a stopped lap on @rego', async () => {
      const { socket } = await atTheNorthEnd(granted);
      expect(
        manager!.startLoop({ name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] })
      ).toEqual({ started: true });
      socket.write('Brackle telepaths: @stop\r\n');
      await until(() => manager!.loops.progress.status === 'stopped');
      expect(manager!.loops.progress.reason).toBe(personStop('Brackle'));
      socket.write('Brackle telepaths: @rego\r\n');
      await until(() => manager!.loops.progress.status === 'running');
    });

    /* A stop the player pressed is theirs to end, as `@ok` leaves it alone. */
    it('resumes nothing the player stopped, and says so', async () => {
      const { socket, world, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
      manager!.stopMoving();
      socket.write('Brackle telepaths: @rego\r\n');
      await until(() => notices.includes(t('session.remotes.regoNothing', { who: 'Brackle' })));
      expect(manager!.walker.progress.status).toBe('stopped');
      expect(sent()).not.toContain('{ok}');
    });

    /* Todo 16: `@loop` by name or by start room, as the palette starts one. */
    it('starts a loop by part of its name, says who, and @stop and @rego work on it', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @loop middle rooms\r\n');
      await until(() => manager!.loops.progress.status === 'running');
      expect(manager!.loops.progress.name).toBe('Corridor: Middle Rooms');
      await until(() => sent().includes('/Brackle {ok}'));
      expect(notices).toContain(
        t('session.remotes.loopStarted', { who: 'Brackle', name: 'Corridor: Middle Rooms' })
      );
      socket.write('Brackle telepaths: @stop\r\n');
      await until(() => manager!.loops.progress.status === 'stopped');
      socket.write('Brackle telepaths: @rego\r\n');
      await until(() => manager!.loops.progress.status === 'running');
    });

    it('takes a running route off for a loop named by its start room, out loud', async () => {
      const { socket, world, notices } = await atTheNorthEnd(granted);
      expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
      socket.write('Brackle telepaths: @loop 1/2\r\n');
      await until(() => manager!.loops.progress.status === 'running');
      expect(manager!.loops.progress.name).toBe('Corridor: South Rooms');
      expect(notices).toContain(
        t('session.remotes.loopReplaced', {
          who: 'Brackle',
          name: 'Corridor: South Rooms',
          was: 'Room 38'
        })
      );
    });

    it('starts nothing when several loops match, and lists them', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @loop rooms\r\n');
      const said = t('session.remotes.loopSeveral', {
        who: 'Brackle',
        request: 'rooms',
        count: 2,
        names: 'Corridor: Middle Rooms; Corridor: South Rooms'
      });
      await until(() => notices.includes(said));
      expect(manager!.loops.progress.status).toBe('idle');
      expect(sent()).not.toContain('{ok}');
    });

    /* Todo 17: `@goto` reads a room the way a loop stop names one. */
    it('walks to a room by name, says who sent it, and @stop and @rego work on it', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @goto Room 36\r\n');
      await until(() => manager!.walker.progress.status === 'walking');
      expect(manager!.walker.progress).toMatchObject({ destination: 'Room 36', total: 4 });
      await until(() => sent().includes('/Brackle {ok}'));
      expect(notices).toContain(
        t('session.remotes.gotoWalking', {
          who: 'Brackle',
          stepCount: 4,
          room: 'Room 36',
          address: '1/36'
        })
      );
      socket.write('Brackle telepaths: @stop\r\n');
      await until(() => manager!.walker.progress.status === 'stopped');
      socket.write('Brackle telepaths: @rego\r\n');
      await until(() => manager!.walker.progress.status === 'walking');
    });

    it('settles a shared name by its map/room, and takes a running lap off out loud', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      expect(
        manager!.startLoop({ name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] })
      ).toEqual({ started: true });
      socket.write('Brackle telepaths: @goto Town Gates 1/27\r\n');
      await until(() => manager!.walker.progress.destination === 'Town Gates');
      expect(manager!.loops.progress.status).toBe('stopped');
      expect(manager!.walker.progress.total).toBe(13);
      expect(notices).toContain(
        t('session.remotes.gotoReplaced', {
          who: 'Brackle',
          stepCount: 13,
          room: 'Town Gates',
          address: '1/27',
          was: 'lap'
        })
      );
    });

    it('walks nothing for a name several rooms share, and lists them', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @goto town gates\r\n');
      const said = t('session.remotes.gotoSeveral', {
        who: 'Brackle',
        request: 'town gates',
        count: 2,
        addresses: '1/25, 1/27'
      });
      await until(() => notices.includes(said));
      expect(manager!.walker.progress.status).toBe('idle');
      expect(sent()).not.toContain('{ok}');
    });

    /* MegaMUD's four-letter room codes are not read: `BFOT` is a name nothing holds. */
    it('walks nothing for a room nothing is called, a room code included', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @goto BFOT\r\n');
      const said = t('session.remotes.gotoNone', { who: 'Brackle', request: 'BFOT' });
      await until(() => notices.includes(said));
      expect(manager!.walker.progress.status).toBe('idle');
      expect(sent()).not.toContain('{ok}');
    });

    /* Rayzor, 2026-10-31: walked as a route of his own, the stopped lap was never gone on with. */
    it('walks to the address @comeback-room states, keeping the lap it stops', async () => {
      const { socket } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      expect(
        manager!.startLoop({ name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] })
      ).toEqual({ started: true });
      socket.write('Brackle telepaths: @comeback-room 1/38\r\n');
      await until(() => manager!.walker.progress.destination === 'Room 38');
      await until(() => sent().includes('/Brackle {ok}'));
      expect(manager!.loops.progress.status).toBe('stopped');
      expect(manager!.walker.progress.asked).toBe(false);
    });

    it('stops nothing when nothing is moving, and says so', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @stop\r\n');
      await until(() => notices.includes(t('session.remotes.stopNothing', { who: 'Brackle' })));
      expect(sent()).not.toContain('{ok}');
    });
  });

  /* One movement at a time from every door, not only from a route: a lap
     started from the palette takes the character off the route it was walking,
     out loud, rather than being superseded silently by its own first leg. */
  it('stops a route the player was walking when a lap is started', async () => {
    const { world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
    expect(
      manager!.startLoop({ name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] })
    ).toEqual({ started: true });
    expect(manager!.loops.progress.status).toBe('running');
  });
});

/**
 * Back: one room the way the character came, per press.
 *
 * The trail is a list of rooms and the move that joined each pair, so going
 * back is a **route to the previous room** and never the opposite of the last
 * direction — the one-way corridor below is the whole reason. And the entry is
 * given up when the character arrives, so the second press goes one further
 * back rather than returning to where the first press started (todo 04).
 */
describe('stepping back the way the character came', () => {
  /**
   * Shore —n→ Cliff Path —e→ Lookout —w→ Shore: a ring walked one way only.
   * The step out of Shore has no opposite, which is what makes going back two
   * steps instead of one.
   */
  const ring = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-back-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Shore', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Cliff Path', x: { e: { m: 1, r: 3 } } },
      { m: 1, r: 3, n: 'Lookout', x: { w: { m: 1, r: 1 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: rooms.length, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** Shore —n⇄s— Beach —n⇄s— Dunes: an ordinary corridor, walkable both ways. */
  const beach = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-back-line-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Shore', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Beach', x: { n: { m: 1, r: 3 }, s: { m: 1, r: 1 } } },
      { m: 1, r: 3, n: 'Dunes', x: { s: { m: 1, r: 2 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: rooms.length, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** On the shore, in the realm, with a prompt's credit to spend. */
  async function onTheShore(world = ring()): Promise<{
    socket: net.Socket;
    world: WorldGraph;
    wire: () => string;
  }> {
    const { sink } = collect();
    manager = build(sink, { world, automation: quiet });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    socket.write('Location:            1,1\r\nShore\r\nObvious exits: north\r\n');
    await until(() => manager!.character.room.number === 1);
    return { socket, world, wire: () => Buffer.concat(chunks).toString('latin1') };
  }

  /**
   * The step reaches the wire, and the room it lands in comes back.
   *
   * **Waiting for the command first is load-bearing**: the arriving room is
   * what *answers the expectation the step queued*, and a room block written
   * before the step is sent resolves off the map instead — which places the
   * character correctly and records no move, so nothing reaches the trail.
   *
   * The block is the name and its exits with no `Location:` line, for the same
   * reason: a stated location is a placement, and this is an arrival.
   */
  async function lands(
    socket: net.Socket,
    wire: () => string,
    command: string,
    name: string,
    exits: string
  ): Promise<void> {
    const before = wire().length;
    await until(() => wire().slice(before).includes(`${command}\r\n`));
    socket.write(`${name}\r\nObvious exits: ${exits}\r\n`);
    /*
     * And the prompt behind it, which every room block on the wire carries.
     * It is the credit the queue's *next* command waits on — without it a
     * fake host of three rooms is a session where the fourth command never
     * goes out, which is the harness's budget and not the client's.
     */
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === name);
  }

  it('asks before a back press becomes a journey, and walks it when agreed', async () => {
    const { socket, world, wire } = await onTheShore();
    expect(manager!.walkRoute(world.route('1/1', '1/2'))).toBeNull();
    await lands(socket, wire, 'n', 'Cliff Path', 'east');

    // No way back west: the ring is walked round, which is two steps.
    expect(manager!.stepBack(null)).toEqual({ confirm: { kind: 'back', name: 'Shore', steps: 2 } });
    // Nothing was sent on the strength of a question.
    expect(manager!.walker.progress.status).not.toBe('walking');

    expect(manager!.stepBack(2)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 2 });
  });

  /*
   * And the entry is given up on arrival. Without that, the walk back records
   * itself and the next press walks back over *that* — two rooms oscillating
   * for ever, which is the naive reverse under another name.
   */
  it('gives the step up on arrival, so the next press goes one further back', async () => {
    const { socket, world, wire } = await onTheShore(beach());
    expect(manager!.walkRoute(world.route('1/1', '1/3'))).toBeNull();
    await lands(socket, wire, 'n', 'Beach', 'north, south');
    await lands(socket, wire, 'n', 'Dunes', 'south');

    // One step south, the way the trail says it came.
    expect(manager!.stepBack(null)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({
      status: 'walking',
      destinationRoom: { map: 1, room: 2 }
    });
    await lands(socket, wire, 's', 'Beach', 'north, south');

    // Not back to the Dunes it has just come from: one further back.
    expect(manager!.stepBack(null)).toEqual({ started: true });
    expect(manager!.walker.progress.destinationRoom).toEqual({ map: 1, room: 1 });
  });

  /* The user, 2026-11-07: after stepping back any number of rooms, Play resumes. */
  it('keeps the stopped route for Play after a step back, and walks it on', async () => {
    const { socket, world, wire } = await onTheShore(beach());
    expect(manager!.walkRoute(world.route('1/1', '1/3'))).toBeNull();
    await lands(socket, wire, 'n', 'Beach', 'north, south');
    manager!.stopMoving();

    expect(manager!.stepBack(null)).toEqual({ started: true });
    await lands(socket, wire, 's', 'Shore', 'north');
    expect(manager!.movement).toMatchObject({ kind: 'route', moving: false, resumable: true });

    expect(manager!.startMoving(null, null)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({
      status: 'walking',
      destinationRoom: { map: 1, room: 3 }
    });
  });

  it('refuses a back press with nothing behind the character', async () => {
    await onTheShore();
    expect(manager!.stepBack(null)).toEqual({ refused: t('session.back.nothingBehind') });
  });
});

/*
 * Off the GreaterMUD lineage `prowess.swing` declines by design, and every
 * row of the survey was a fight nobody could price — ranked nearest first, so
 * a Paladin with 74,000 fights on record was shown the lairs round the bank
 * (2026-09-19, Festus on Paradigm). The record measures what the arithmetic
 * cannot: damage a round, against the monster's health.
 */
describe('the hunting survey prices a kill off the fight record', () => {
  /**
   * A town and two lairs in a line, from a realm that names no family; a
   * dragon's third. `untimed`: the lairs' `Delay` left out, as a MegaMUD
   * export leaves it, and an arena north of the square with no lair at all.
   */
  const lairs = (dragon = false, goodOrc = false, untimed = false): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-hunt-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const timed = (rooms: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
      untimed
        ? [
            ...rooms.map(({ dl: _dl, ...room }) =>
              room['r'] === 1
                ? { ...room, x: { ...(room['x'] as object), n: { m: 1, r: 5 } } }
                : room
            ),
            { m: 1, r: 5, n: 'Arena', x: { s: { m: 1, r: 1 } } }
          ]
        : rooms;
    const rooms = timed([
      { m: 1, r: 1, n: 'Town Square', x: { e: { m: 1, r: 2 } } },
      {
        m: 1,
        r: 2,
        n: 'Goblin Warren',
        x: { w: { m: 1, r: 1 }, e: { m: 1, r: 3 } },
        lair: '(Max 1): 7,',
        dl: 2
      },
      {
        m: 1,
        r: 3,
        n: 'Orc Pit',
        x: { w: { m: 1, r: 2 }, ...(dragon ? { e: { m: 1, r: 4 } } : {}) },
        lair: '(Max 1): 8,',
        dl: 2
      },
      ...(dragon
        ? [{ m: 1, r: 4, n: 'Dragon Lair', x: { w: { m: 1, r: 3 } }, lair: '(Max 1): 9,', dl: 2 }]
        : [])
    ]);
    const mob = (n: string, id: number, hp: number, xp: number, dr = 0) => ({
      n,
      hp,
      i: [id],
      d: 'h',
      ac: 20,
      ...(dr > 0 ? { dr } : {}),
      xp,
      pf: [{ a: [[1, 1, 200, 3, 9, 1000, 0]], c: [] }]
    });
    const header = {
      v: 32,
      source: 'test',
      rooms: rooms.length,
      generatedAt: 'x',
      mobs: [
        mob('goblin', 7, 200, 300),
        { ...mob('orc', 8, 300, 400, 300), ...(goodOrc ? { ep: 'a' } : {}) },
        ...(dragon
          ? [
              {
                ...mob('dragon', 9, 5000, 9000),
                pf: [{ a: [[1, 1, 400, 200, 300, 1000, 0]], c: [] }]
              }
            ]
          : [])
      ]
    };
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [JSON.stringify(header), ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** `stat all` as GreaterMUD prints it: the tell of the family, and the blow it states. */
  const STATED_SHEET = [
    'Name: Festus                                     Illu:           25',
    'HP Regen:   6/18       AC vs Evil:  68           Cold Resist:     0',
    'MA Regen:   3/3        Shadow:       0           Water Resist:    0',
    'Attacks:',
    'Type        Swings   Accy   Min   Max   QnD(Total)   Avg/Rnd(+xtra)',
    'Attack       3.584    105     8    25     0(3)            65(67)  '
  ];

  /** The survey once every lair's fight has been run (`OddsBook`), asked until it has. */
  async function settled(): Promise<HuntingAdvice> {
    let advice = manager!['errands'].huntingGrounds(null);
    await until(() => {
      advice = manager!['errands'].huntingGrounds(null);
      return advice.excluded.unsimulated === 0;
    });
    return advice;
  }

  /** A record that measured fifty a round, and what it was asked with. */
  function record(): { fights: FightSink; asked: Array<{ level: number; ask: MeasureAsk }> } {
    const asked: Array<{ level: number; ask: MeasureAsk }> = [];
    return {
      asked,
      fights: {
        record: () => {},
        measured: (level, ask): MeasuredOutput => {
          asked.push({ level, ask });
          return { perRound: 50, fights: 40, fromLevel: level };
        }
      }
    };
  }

  async function surveyed(
    fights: FightSink | undefined,
    sheet: string[] = [],
    dragon = false,
    goodOrc = false,
    spawns?: Map<string, LearnedSpawns>,
    opener = '',
    kept?: KeptSpeed,
    mobRules: MobRule[] = []
  ): Promise<Awaited<ReturnType<typeof client>>> {
    const { sink } = collect();
    manager = build(sink, {
      world: lairs(dragon, goodOrc, spawns !== undefined),
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false,
        onEnterRealm: [],
        rules: [],
        combat: { ...DEFAULT_CONFIG.automation.combat, opener, mobRules }
      },
      fights,
      ...(spawns === undefined
        ? {}
        : {
            lore: {
              ...NO_LORE,
              spawnsAt: (room: string) => spawns.get(room) ?? null,
              allSpawns: () => spawns,
              observeRefill: () => {}
            }
          })
    });
    if (kept !== undefined) manager.useRealm(NO_REALM_PLAYERS, NO_RECORD, kept);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    socket.write(
      'Name: Festus Marcus                    Lives/CP:      9/1\r\n' +
        'Race: Kang        Exp: 792666          Perception:     62\r\n' +
        'Class: Paladin    Level: 10            Stealth:         0\r\n' +
        'Hits:   148/148   Armour Class:  46/5  Thievery:        0\r\n' +
        'Mana:     5/26    Spellcasting: 66     Traps:           0\r\n'
    );
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    if (sheet.length > 0) {
      socket.write(sheet.map((row) => `${row}\r\n`).join('') + '[HP=148/MA=5]:' + PROMPT_REPAINT);
      await until(() => manager!.character.stated != null);
    }
    socket.write('Location:            1,1\r\nTown Square\r\nObvious exits: east\r\n');
    await until(
      () => manager!.character.progress.level === 10 && manager!.character.room.number !== null
    );
    return socket;
  }

  /* Todo 48: `Mob.Killed` splits a kill among the party (mamba: 50,000 paid 8,333 six ways). */
  it('prices each kill at its share of the party', async () => {
    const socket = await surveyed(record().fights);
    const goblinPay = (advice: HuntingAdvice): number | null | undefined =>
      [...advice.spots, ...advice.unmeasured].find((spot) => spot.mobs[0]?.name === 'goblin')
        ?.mobs[0]?.experience;
    // Positive control: alone, the database's whole kill.
    const alone = await settled();
    expect(goblinPay(alone)).toBe(300);
    expect(alone.pay).toEqual({ scale: 1, monsters: 0, share: 1 });

    socket.write('Soul started to follow you.\r\n[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.party.members.length > 0);
    const paired = await settled();
    expect(paired.pay?.share).toBe(2);
    expect(goblinPay(paired)).toBe(150);
  });

  /* Todo 152: in a party, a spot is priced with the members fighting beside the character. */
  it('prices each spot with the members fighting beside it', async () => {
    const fights: FightSink = {
      ...record().fights,
      memberMeasured: (name) => (name === 'Soul' ? { perRound: 50, fights: 40 } : null)
    };
    const socket = await surveyed(fights);
    // Kept beneath the level too: a party kills a goblin quick enough to make it so.
    const goblin = async (): Promise<{ advice: HuntingAdvice; mob: SpotMob | undefined }> => {
      await settled();
      const advice = manager!['errands'].huntingGrounds(null, null, { beneath: true });
      const spot = [...advice.spots, ...advice.unmeasured].find(
        (each) => each.mobs[0]?.name === 'goblin'
      );
      return { advice, mob: spot?.mobs[0] };
    };
    const alone = await goblin();
    expect(alone.advice.assumptions.party).toBeNull();
    // A member whose health nobody has said takes its share of the exp and is not in the fight.
    socket.write('Soul started to follow you.\r\n[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.party.members.length > 0);
    const unread = await goblin();
    expect(unread.advice.pay?.share).toBe(2);
    expect(unread.advice.assumptions.party).toMatchObject({ fighters: 0, leftOut: 1 });
    expect(unread.mob?.rounds).toBe(alone.mob?.rounds);
    // Its client says its health: it fights, dealing its measured fifty a round.
    socket.write('Soul telepaths: {HP=320/320,MA=0/0}\r\n[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.party.members[0]?.vitals !== null);
    const beside = await goblin();
    expect(beside.advice.assumptions.party).toMatchObject({
      fighters: 1,
      leftOut: 0,
      unmeasured: 0,
      damage: 50
    });
    expect(beside.mob?.rounds).toBeLessThan(alone.mob!.rounds!);
    // The blows stay whole in the estimate; the run fight shares them.
    expect(beside.mob?.perRound).toBe(alone.mob?.perRound);
  });

  /* 2026-10-06: read afresh on each connection, orohost's speed took a caster eleven minutes. */
  it('prices the first survey of a connection at the speed kept for the address dialled', async () => {
    const remembered: number[] = [];
    await surveyed(undefined, [], false, false, undefined, '', {
      recall: () => 5,
      remember: (speed) => void remembered.push(speed)
    });
    const advice = await settled();
    expect(advice.assumptions.constants.speed).toBe(5);
    expect(remembered).toEqual([]);
  });

  it('prices the rounds as the monster’s health over the measured round', async () => {
    const { fights, asked } = record();
    await surveyed(fights);
    const advice = await settled();

    expect(asked.at(-1)).toEqual({
      level: 10,
      ask: {
        least: DEFAULT_INTERNAL.tuning.hunting.measuredFightsMin,
        roundMs: 5000,
        openerRounds: 1
      }
    });
    expect(advice.assumptions.measured).toEqual({ perRound: 50, fights: 40, fromLevel: 10 });
    const rows = [...advice.spots, ...advice.unmeasured];
    const goblin = rows.find((spot) => spot.mobs[0]?.name === 'goblin');
    expect(goblin?.mobs[0]?.rounds).toBe(4);
    expect(goblin?.estimate.unknown).not.toContain('rounds');
  });

  /* orohost runs every clock five times as fast (`GameSpeed`): a round a second, the rest ticks and the walk with it. */
  it('prices the rounds at the realm’s speed once a fight’s rounds are read', async () => {
    const { fights, asked } = record();
    await surveyed(fights);
    const socket = await client();
    let now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now });
    try {
      for (let round = 1; round <= DEFAULT_INTERNAL.tuning.hunting.speedRounds + 1; round += 1) {
        socket.write(
          `The orc rogue slashes you for 1 damage!\r\n[HP=${148 - round}/MA=5]:` + PROMPT_REPAINT
        );
        await until(() => manager!.character.vitals.hp === 148 - round);
        vi.setSystemTime((now += 1000));
      }
    } finally {
      vi.useRealTimers();
    }
    await settled();
    expect(asked.at(-1)?.ask.roundMs).toBe(1000);
    // The figure an extension reads (`ExtensionSessionHost.realmSpeed`).
    expect(manager!['errands'].realmSpeed).toBe(5);
  });

  /*
   * Todo 71: a dungeon whose only way in is a stair for levels up to 10.
   * Standing inside it at level 10 with a level ready, every lair in it is one
   * the character could not get back to from the trainer once trained.
   */
  it('leaves out what the next level would shut it out of, with that level ready', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-gate-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      {
        m: 1,
        r: 1,
        n: 'Town Square',
        s: 26,
        x: { d: { m: 1, r: 2, i: 'Level: 0 to 10' } }
      },
      {
        m: 1,
        r: 2,
        n: 'Goblin Warren',
        x: { u: { m: 1, r: 1 }, e: { m: 1, r: 3 } },
        lair: '(Max 1): 7,',
        dl: 2
      },
      { m: 1, r: 3, n: 'Orc Pit', x: { w: { m: 1, r: 2 } }, lair: '(Max 1): 8,', dl: 2 }
    ];
    const mob = (n: string, id: number) => ({
      n,
      hp: 200,
      i: [id],
      d: 'h',
      ac: 20,
      xp: 300,
      pf: [{ a: [[1, 1, 200, 3, 9, 1000, 0]], c: [] }]
    });
    const header = {
      v: 32,
      source: 'test',
      rooms: rooms.length,
      generatedAt: 'x',
      mobs: [mob('goblin', 7), mob('orc', 8)],
      shops: [{ id: 26, n: 'Training Room', items: [], t: 8, min: 1, max: 99, markup: 0 }]
    };
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [JSON.stringify(header), ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: { ...DEFAULT_CONFIG.automation, enabled: false, onEnterRealm: [], rules: [] },
      fights: record().fights
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    socket.write(
      'Name: Festus Marcus                    Lives/CP:      9/1\r\n' +
        'Race: Kang        Exp: 792666          Perception:     62\r\n' +
        'Class: Paladin    Level: 10            Stealth:         0\r\n' +
        'Hits:   148/148   Armour Class:  46/5  Thievery:        0\r\n' +
        'Mana:     5/26    Spellcasting: 66     Traps:           0\r\n'
    );
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    socket.write('Location:            1,3\r\nOrc Pit\r\nObvious exits: west\r\n');
    await until(
      () => manager!.character.progress.level === 10 && manager!.character.room.number === 3
    );
    // Experience still owed: the dungeon is the character's to hunt.
    socket.write(
      'Exp: 792666 Level: 10 Exp needed for next level: 500 (800000) [99%]\r\n[HP=148/MA=5]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.character.progress.expNeeded === 500);
    let advice = await settled();
    expect(advice.excluded.gated).toBe(0);
    expect(advice.spots.length + advice.unmeasured.length).toBe(2);
    // A level ready: from the trainer at 11 the stair is shut, and so is every lair below it.
    socket.write(
      'Exp: 800100 Level: 10 Exp needed for next level: 0 (800000) [100%]\r\n[HP=148/MA=5]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.character.progress.expNeeded === 0);
    advice = await settled();
    expect(advice.excluded.gated).toBe(2);
    expect(advice.spots).toHaveLength(0);
    // Asked to keep them, for a planner weighing the training against them (2026-10-06): kept, and marked.
    const kept = manager!['errands'].huntingGrounds(null, null, { gated: true });
    expect(kept.excluded.gated).toBe(0);
    const marked = [...kept.spots, ...kept.unmeasured];
    expect(marked).toHaveLength(2);
    expect(marked.every((spot) => spot.closesWithTraining === true)).toBe(true);
  });

  /*
   * A `bs` opener is credited only where the weapon in hand lets it land: the
   * pig on a spit is refused every time, and crediting it priced every
   * single-monster lair as a one-round kill (2026-10-03).
   */
  it('credits a backstab opener only with a weapon the server lets backstab', async () => {
    await surveyed(record().fights, [], false, false, undefined, 'bs');
    const holding = (weapon: { min: number; max: number; kind: number }): CharacterState => ({
      ...manager!.character,
      inventory: {
        ...manager!.character.inventory,
        items: [{ name: 'weapon', equipped: true, kind: 'weapon', weapon } as never]
      }
    });
    const survey = (as: CharacterState): HuntingAdvice =>
      manager!['errands'].huntingGrounds(null, null, { as });
    expect(survey(holding({ min: 2, max: 12, kind: 1 })).assumptions.backstab).toBe(false);
    expect(survey(holding({ min: 2, max: 8, kind: 2 })).assumptions.backstab).toBe(true);
    // An empty hand backstabs (`AttackCommand.cs:115`).
    expect(survey(manager!.character).assumptions.backstab).toBe(true);
  });

  it('lists past the measured few rather than cutting the realm at them', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      hunting: { ...DEFAULT_INTERNAL.tuning.hunting, maxSpots: 1 }
    });
    await surveyed(record().fights);
    const advice = await settled();
    expect(advice.spots).toHaveLength(1);
    expect(advice.unmeasured).toHaveLength(1);

    // And measures the one a reader opened, so what it would walk is a ring.
    const rough = advice.unmeasured[0]!.key;
    const opened = manager!['errands'].huntingGrounds(null, rough);
    expect(opened.spots.map((spot) => spot.key)).toContain(rough);
    expect(opened.unmeasured).toHaveLength(0);

    // And the next page measures the next spot down, leaving the first rough.
    const next = manager!['errands'].huntingGrounds(null, null, { page: 1 });
    expect(next.spots.map((spot) => spot.key)).toEqual([rough]);
    expect(next.unmeasured.map((spot) => spot.key)).toEqual(advice.spots.map((spot) => spot.key));
  });

  /* 2026-10-08: a spot measured at 37.7k ranked 72nd behind paced guesses, past every page read. */
  it('measures on the first page a spot measured at this level, and one the asker names', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      hunting: { ...DEFAULT_INTERNAL.tuning.hunting, maxSpots: 1 }
    });
    await surveyed(record().fights);
    const advice = await settled();
    const rough = advice.unmeasured[0]!.key;
    // Positive control: guessed alone it is off the first page.
    expect(advice.spots.map((spot) => spot.key)).not.toContain(rough);

    const errands = manager!['errands'];
    const asked = errands.huntingGrounds(null, null, { measure: [rough] });
    expect(asked.spots.map((spot) => spot.key)).toContain(rough);
    expect(asked.unmeasured).toHaveLength(0);
    // Named on the first page only: a later page does not measure it twice.
    expect(errands.huntingGrounds(null, null, { page: 1, measure: [rough] }).spots).toHaveLength(1);

    const rate: MeasuredRate = { perHour: 1, minutes: 30, level: 10, at: Date.now() };
    errands['session'].rates = () => new Map([[rough, rate]]);
    const paid = errands.huntingGrounds(null, null);
    expect(paid.spots.map((spot) => spot.key)).toContain(rough);
    expect(paid.spots.find((spot) => spot.key === rough)?.estimate.measured?.perHour).toBe(1);
  });

  /*
   * The local realm's `gmud.mdb` states no `Delay`, so no lair had a clock,
   * no spot a rate, and nothing was ever added to the cave bear's wait. What
   * the wire timed stands in: the goblin's own rooms, the orc's borrowed from
   * the realm's usual, and the arena that has no lair a spot of its own.
   */
  it('prices a lair the database gives no clock by what the wire timed', async () => {
    const gaps = (refills: number[], seen: Record<string, number>): LearnedSpawns => ({
      refills,
      seen,
      at: 1,
      v: SPAWNS_VERSION
    });
    await surveyed(
      record().fights,
      [],
      false,
      false,
      new Map([
        ['1/2', gaps([20, 30, 40], { goblin: 3 })],
        ['1/5', gaps([10, 12, 14], { goblin: 3 })]
      ])
    );
    const advice = await settled();
    const rows = [...advice.spots, ...advice.unmeasured];
    const goblin = rows.find(
      (spot) => spot.key.startsWith('lair:') && spot.mobs[0]?.name === 'goblin'
    );
    expect(goblin).toMatchObject({ clock: 'timed', respawnSeconds: 30 });
    expect(goblin?.estimate.unknown).not.toContain('respawn');
    // The arena is not a lair, so it is not the realm's usual lair clock.
    expect(rows.find((spot) => spot.mobs[0]?.name === 'orc')).toMatchObject({
      clock: 'usual',
      respawnSeconds: 30
    });
    expect(rows.find((spot) => spot.key === 'seen:1/5')).toMatchObject({
      clock: 'timed',
      respawnSeconds: 12
    });
  });

  /*
   * Caught on review: a swing that lands nothing is a refusal, not a decline,
   * and the record priced it anyway — a lair the character cannot hurt,
   * ranked by what it pays. `stat all` states the blow on GreaterMUD (`rm`
   * answering is the tell), and the orc's resistance takes all of it.
   */
  it('lets a refusal stand where the arithmetic priced the fight and found no way to win', async () => {
    const { fights, asked } = record();
    await surveyed(fights, STATED_SHEET);
    const advice = await settled();
    const rows = [...advice.spots, ...advice.unmeasured];
    // Positive control: the swing priced the goblin itself.
    expect(rows.find((spot) => spot.mobs[0]?.name === 'goblin')?.mobs[0]?.rounds).not.toBeNull();
    const orc = rows.find((spot) => spot.mobs[0]?.name === 'orc');
    expect(orc?.estimate.unknown).toContain('rounds');
    expect(advice.assumptions.measured).toBeNull();
    expect(asked).toHaveLength(0);
    // The standing tick's health, read off the sheet's `HP Regen: 6/18`.
    expect(advice.assumptions.passiveHealthPerTick).toBe(6);
    expect(advice.assumptions.restingHealthPerTick).toBe(18);
  });

  /*
   * Todo 03: a lair whose fight, run at full health, is not survivable is not
   * a hunting ground, and one whose fight has not been run yet is not known
   * to be one. The dragon swings 200 to 300 at a character with 148 hp.
   */
  it('leaves out a lair it is not survivable to hunt, and says so', async () => {
    await surveyed(record().fights, STATED_SHEET, true);
    const advice = await settled();
    const rows = [...advice.spots, ...advice.unmeasured];
    // Positive control: the goblin's fight was run and kept.
    expect(rows.find((spot) => spot.mobs[0]?.name === 'goblin')).toBeDefined();
    expect(rows.find((spot) => spot.mobs[0]?.name === 'dragon')).toBeUndefined();
    expect(advice.excluded.unsurvivable).toBe(1);
  });

  it('leaves out a lair whose every monster costs evil points to attack, and counts it', async () => {
    await surveyed(record().fights, [], false, true);
    const advice = await settled();
    const rows = [...advice.spots, ...advice.unmeasured];
    // Positive control: the goblin is kept.
    expect(rows.find((spot) => spot.mobs[0]?.name === 'goblin')).toBeDefined();
    expect(rows.find((spot) => spot.mobs[0]?.name === 'orc')).toBeUndefined();
    expect(advice.excluded.evil).toBe(1);
  });

  /*
   * 2026-11-05: Konami sent Yang to the drunken gamblers under a `never` row,
   * and auto-combat stood beside them. A monster under a stance row is never
   * fought on a hunt.
   */
  it('leaves out a lair whose every monster has a stance row, and counts it', async () => {
    const never: MobRule[] = [{ mob: 'orc', treat: 'never' }];
    await surveyed(record().fights, [], false, false, undefined, '', undefined, never);
    const advice = await settled();
    const rows = [...advice.spots, ...advice.unmeasured];
    // Positive control: the goblin, with no row, is kept.
    expect(rows.find((spot) => spot.mobs[0]?.name === 'goblin')).toBeDefined();
    expect(rows.find((spot) => spot.mobs[0]?.name === 'orc')).toBeUndefined();
    expect(advice.excluded.leftAlone).toBe(1);
  });

  it('keeps a lair whose monster has a band row', async () => {
    const high: MobRule[] = [{ mob: 'orc', treat: 'high' }];
    await surveyed(record().fights, [], false, false, undefined, '', undefined, high);
    const advice = await settled();
    const rows = [...advice.spots, ...advice.unmeasured];
    expect(rows.find((spot) => spot.mobs[0]?.name === 'orc')).toBeDefined();
    expect(advice.excluded.leftAlone).toBe(0);
  });

  it('leaves the rounds unknown, and says nothing measured, with no record to ask', async () => {
    await surveyed(undefined);
    const advice = await settled();
    const rows = [...advice.spots, ...advice.unmeasured];
    // Positive control: both lairs were reached and kept.
    expect(rows).toHaveLength(2);
    expect(rows.every((spot) => spot.estimate.unknown.includes('rounds'))).toBe(true);
    expect(advice.assumptions.measured).toBeNull();
  });
});

/*
 * A talk-box line of several commands (todo 04): `s;recover corpse;2d,6s`.
 * Queued at the player's own band and sent a prompt at a time, because the
 * realm drops the twentieth command it is handed at once, and each one goes
 * out down the path a keystroke takes, so it is the player's.
 */
describe('a talk-box line of several commands', () => {
  const paced: AutomationConfig = {
    ...DEFAULT_CONFIG.automation,
    // Off: the player's own line goes whatever the master switch says.
    enabled: false,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: [],
    pacing: { window: 2, minGapMs: 10, ackTimeoutMs: 30_000 }
  };

  async function inTheRealm(automation: AutomationConfig = paced): Promise<{
    socket: net.Socket;
    sent: Array<{ command: string; source: string }>;
    notices: string[];
  }> {
    const sent: Array<{ command: string; source: string }> = [];
    const { sink, notices } = collect();
    manager = build(
      { ...sink, command: (command, source) => sent.push({ command, source }) },
      { automation }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    return { socket, sent, notices };
  }

  it('sends each command in turn, a prompt at a time, as the player’s own', async () => {
    const { socket, sent } = await inTheRealm();
    manager!.sendMacro('smile;2wave');
    await until(() => sent.length === 2);
    // The window is two, so the third waits for the realm to answer.
    expect(manager!.queue.snapshot.pending).toEqual([
      expect.objectContaining({ command: 'wave', priority: 'user', typed: true })
    ]);
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    await until(() => sent.length === 3);
    expect(sent).toEqual([
      { command: 'smile', source: 'user' },
      { command: 'wave', source: 'user' },
      { command: 'wave', source: 'user' }
    ]);
  });

  it('expands an alias first, so a named macro goes out a prompt at a time (todo 74)', async () => {
    const { socket, sent } = await inTheRealm({
      ...paced,
      aliases: { ret: 'smile;2wave', kk: 'grin' }
    });
    // Positive control: a line that is no alias goes as typed.
    manager!.sendMacro('nod');
    await until(() => sent.length === 1);
    manager!.sendMacro('kk at all');
    await until(() => sent.length === 2);
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    manager!.sendMacro('ret');
    await until(() => sent.length === 4);
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    await until(() => sent.length === 5);
    expect(sent.map((entry) => entry.command)).toEqual([
      'nod',
      'grin at all',
      'smile',
      'wave',
      'wave'
    ]);
  });

  it('refuses a line for a character that is not connected, out loud', () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: paced });
    manager.sendMacro('smile;wave');
    expect(notices).toContain(t('session.macro.offline'));
    expect(manager.queue.snapshot.depth).toBe(0);
  });

  it('refuses a line that stands for more than the ceiling, out loud', async () => {
    const { sent, notices } = await inTheRealm();
    const count = tuning().session.macroCommands + 1;
    manager!.sendMacro(`${count}s`);
    expect(notices).toContain(
      t('session.macro.tooMany', { count, limit: tuning().session.macroCommands })
    );
    expect(manager!.queue.snapshot.depth).toBe(0);
    expect(sent).toEqual([]);
  });

  it('drops what is still waiting at the box’s press, and at a death, and says so', async () => {
    const { socket, sent, notices } = await inTheRealm();
    manager!.sendMacro('4s');
    await until(() => sent.length === 2);
    manager!.dropTyped();
    expect(notices).toContain(t('session.macro.dropped.many', { count: 2 }));
    expect(manager!.queue.snapshot.depth).toBe(0);

    // Two still in flight, so all three of these wait.
    manager!.sendMacro('3n');
    expect(manager!.queue.snapshot.depth).toBe(3);
    socket.write('You have been killed!\r\n');
    await until(() => notices.includes(t('session.macro.droppedDied.many', { count: 3 })));
    expect(manager!.queue.snapshot.depth).toBe(0);
  });

  // Todo 83: the terminal sends each key, so the server holds the line by Enter.
  it('erases a client command typed in the terminal and runs it instead', async () => {
    const { socket, notices } = await inTheRealm();
    const written = wire(socket);
    for (const key of 'get all') manager!.send(key);
    manager!.send('\r');
    // Positive control: the floor is empty, so the command ran and said so.
    await until(() => notices.includes(t('session.clientCommand.getAllEmpty')));
    await until(() => written().length >= 14);
    expect(written()).toBe(`get all${'\b'.repeat(7)}`);
    expect(manager!.queue.snapshot.depth).toBe(0);
  });

  it('commits any other line typed in the terminal as it always has', async () => {
    const { socket } = await inTheRealm();
    const written = wire(socket);
    for (const key of 'smile') manager!.send(key);
    manager!.send('\r');
    await until(() => written().includes('\r\n'));
    expect(written()).toBe('smile\r\n');
  });
});

/*
 * Todo 818: a monster whose row says `escape` — MegaMUD's *Flee* — is run from
 * while it is here, in a fight or not, through the same escape and under the
 * same switch as every other reason. The fork ran with the switch off.
 */
describe('running from a monster its row names', () => {
  const dreading = (enabled: boolean): AutomationConfig => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: [],
    combat: {
      ...DEFAULT_CONFIG.automation.combat,
      mobRules: [{ mob: 'black ooze', treat: 'escape' }]
    },
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      retreat: { ...DEFAULT_CONFIG.automation.safety.retreat, enabled, cooldownMs: 3000 }
    }
  });
  const ROOM = 'Rat Cellar\r\nAlso here: black ooze.\r\nObvious exits: north, south\r\n';

  async function standingBeside(enabled: boolean) {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: dreading(enabled) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('[HP=100]:\r\n');
    return { notices, traces, wire: () => Buffer.concat(chunks).toString('latin1') };
  }

  it('runs from it with Auto-Retreat on, before any fight', async () => {
    const { notices, wire } = await standingBeside(true);
    await until(() => /\bn\r\n/.test(wire()));
    expect(
      notices.some(
        composes(RUNNING, {
          direction: 'n',
          why: t('session.safety.whyDreaded', { mob: 'black ooze' })
        })
      )
    ).toBe(true);
  });

  it('stays with Auto-Retreat off, and says so', async () => {
    const { notices, traces, wire } = await standingBeside(false);
    const reason = t('session.safety.retreatOffReason');
    const switchedOff = t('session.safety.escapeSwitchedOff', {
      why: t('session.safety.whyDreaded', { mob: 'black ooze' }),
      reason
    });
    await until(() => notices.includes(switchedOff));
    expect(notices.filter(composes(NOT_RUNNING))).toEqual([switchedOff]);
    expect(wire()).not.toMatch(/\b[nsewud]\r\n/);
    await until(() => traces.some((trace) => trace.safety.length > 0));
    expect(traces.at(-1)?.safety[0]).toMatchObject({
      action: 'retreat',
      acted: false,
      refused: reason
    });
  });
});

/* 2026-10-02: every settings reload planned the preferred loops' legs again, 184ms each time. */
describe('the corridors this character prefers', () => {
  it('are planned again when the loops change, not on every reload', () => {
    const world = haven();
    const preferring: AutomationConfig = {
      ...DEFAULT_CONFIG.automation,
      loops: [
        {
          name: 'hall',
          stops: [{ room: 'Haven Hall 1/1' }, { room: 'Rat Lair 1/3' }],
          bounce: true,
          prefer: true
        }
      ]
    };
    manager = build(collect().sink, { world, automation: preferring });
    const errands = (manager as unknown as { errands: Errands }).errands;
    const route = vi.spyOn(world, 'route');
    expect(errands.preferredEdges().size).toBeGreaterThan(0);
    const planned = route.mock.calls.length;
    expect(planned).toBeGreaterThan(0);
    manager.configure(structuredClone(preferring), DEFAULT_CONFIG.connection.login);
    errands.preferredEdges();
    expect(route.mock.calls.length).toBe(planned);
    manager.configure({ ...preferring, loops: [] }, DEFAULT_CONFIG.connection.login);
    expect(errands.preferredEdges().size).toBe(0);
  });
});

/*
 * 2026-10-02: an extension was configured with its own layer already over the
 * character's settings, so a floor it raised from the character's value was
 * raised from its own last value instead, every reload.
 */
describe('an extension configured', () => {
  it("is handed the character's own settings, its layer left off", () => {
    const seen: string[] = [];
    let lay: ((writes: Array<readonly [readonly string[], unknown]> | null) => void) | null = null;
    const { sink } = collect();
    manager = build(sink, {
      extensions: {
        extensions: [
          {
            manifest: { name: 'probe', title: 'Probe', main: 'main.mjs' },
            dir: '/nowhere',
            module: {
              session: (host: ExtensionSessionHost) => {
                lay = (writes) => host.layer(writes);
                return {
                  view: () => null,
                  configure: (config: AutomationConfig) => void seen.push(config.combat.attack)
                };
              }
            }
          }
        ],
        home: '/nowhere',
        records: () => '/nowhere',
        keep: () => null,
        backscroll: () => Promise.resolve('')
      }
    } as unknown as SessionDeps);
    const own = {
      ...DEFAULT_CONFIG.automation,
      combat: { ...DEFAULT_CONFIG.automation.combat, attack: 'a' }
    };
    manager.configure(own, DEFAULT_CONFIG.connection.login);
    lay!([[['combat', 'attack'], 'kic']]);
    expect(seen.at(-1)).toBe('a');
    expect(seen.length).toBeGreaterThan(1);
  });
});

/*
 * Todo 22 (2026-10-03_17-51-16_festus.mudcap.jsonl t=874079): Festus stepped
 * `se` at 319/319 into Overgrown Forest Trail as an angry blood skeleton walked
 * in. `Also here:` came while the step was unanswered and was refused; the
 * `Obvious exits:` line in the same read answered the step. The fight was then
 * turned down on the odds, and the skeleton swung first 1,490 ms later. Now the
 * exits line opens it, with no wait for a later line.
 */
describe('a monster in the room a step arrives in', () => {
  const trail = (): WorldGraph =>
    worldOf(
      [
        { m: 17, r: 54, n: 'Dirt Path', x: { se: { m: 17, r: 55 } } },
        { m: 17, r: 55, n: 'Overgrown Forest Trail', x: { e: { m: 17, r: 56 } } },
        { m: 17, r: 56, n: 'Thick Brush', x: {} }
      ],
      {
        v: 32,
        mobs: [
          {
            n: 'angry blood skeleton',
            hp: 300,
            i: [1212],
            d: 'h',
            ac: 40,
            xp: 900,
            pf: [{ a: [[1, 1, 200, 40, 110, 250, 0]], c: [] }]
          }
        ]
      }
    );

  it('is attacked on the exits line that answers the step', async () => {
    const { sink } = collect();
    manager = build(sink, {
      world: trail(),
      automation: {
        ...quiet,
        combat: {
          ...DEFAULT_CONFIG.automation.combat,
          engage: 'hostile',
          attack: 'aa'
        }
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    socket.write('Health: 319/319 [100%]\r\n[HP=319/319]:' + PROMPT_REPAINT);
    socket.write('Location:            17,54\r\nDirt Path\r\nObvious exits: southeast\r\n');
    await until(() => manager!.character.room.number === 54);

    manager.send('se\r');
    await until(() => /\bse\r\n/.test(sent()));
    // One read, as the capture has it: no prompt behind the exits line.
    socket.write(
      'Overgrown Forest Trail\r\nAlso here: angry blood skeleton.\r\nObvious exits: east\r\n'
    );
    await until(() => /aa angry blood skeleton\r\n/.test(sent()));
    expect(manager.character.vitals.hp).toBe(319);
    expect(manager.character.combat.blows).toBe(0);
  });
});

/*
 * Todo 24: the player answered the reset question after `spells` had listed
 * the new character's book, and the forget put the book back to never read.
 * Nothing asked again, so a scroll read into it appended nothing, and a
 * planner reading the book bought the same scroll 40 times.
 */
describe('forgetting the character that was here before', () => {
  it('lists the book again, so the new character has one', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: quiet });
    manager.useRealm(NO_REALM_PLAYERS, { ...NO_RECORD, forget: () => true });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));
    const asked = (): number =>
      Buffer.concat(received).toString('latin1').split('spells\r\n').length - 1;

    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => asked() === 1);
    socket.write('You have no spells.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.spellbook !== null);
    expect(manager.character.spellbook).toEqual([]);

    expect(manager.forgetCharacter()).toBe(true);
    expect(manager.character.spellbook).toBeNull();
    await until(() => asked() === 2);
    socket.write('You have no spells.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.spellbook !== null);
    expect(manager.character.spellbook).toEqual([]);
  });
});
