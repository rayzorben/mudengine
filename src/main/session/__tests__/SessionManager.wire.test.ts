import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import iconv from 'iconv-lite';
import { editorInput } from '../editorInput';
import { IDLE_FLUSH_MS, SessionManager } from '../SessionManager';
import type { SessionSink } from '../SessionSink';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { WorldGraph } from '../../world/WorldGraph';
import { t } from '../../app/i18n';
import { composes } from '../../app/copyMatch';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { ABANDON_MS } from '../TerminalFeed';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { setTuning } from '../../app/tuning';
import { SHIPPED_WORLD_LABEL } from '../../../shared/worlds';
import {
  build,
  client,
  collect,
  haven,
  port,
  quiet,
  until,
  useSessionServer
} from './sessionHarness';

useSessionServer();

let manager: SessionManager | null = null;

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

  /* The realm's handoff, 2026-12-06, section 7: the line, then the connection closes. */
  it('carries the minutes when the realm locked the login out', async () => {
    const { sink, drops } = collect();
    manager = build(sink, {
      login: {
        enabled: true,
        learn: false,
        username: 'vaelor',
        password: 'secret',
        steps: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });

    const socket = await client();
    socket.write(
      'That account is temporarily locked due to too many failed login attempts. You may try again in 3 minute(s).\r\n'
    );
    await until(() => manager!.lines.some((line) => /temporarily locked/.test(line.plain)));
    socket.destroy();

    await until(() => drops.length > 0);
    expect(drops).toEqual([{ lockedOutMinutes: 3 }]);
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
 * Cretin on OCI, 2026-12-12 06:00:54 UTC: ten bats walked in on ten lines of
 * one read and the room was appraised on each, ahead of the room spell that
 * read's last line sent. The appraisal is of the state as it stands, so one
 * a read says the same.
 */
describe('the room appraised once a socket read', () => {
  it('reads the verdict once for a read of three lines that each changed the character', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: quiet });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Rat Cellar\r\nAlso here: Gorgo.\r\nObvious exits: north, south\r\n[HP=100]:\r\n');
    await until(() => manager!.character.vitals.hp === 100);
    const read = vi.spyOn(manager.appraisal, 'verdict', 'get');

    socket.write('[HP=90]:\r\n[HP=80]:\r\n[HP=70]:\r\n');
    await until(() => manager!.character.vitals.hp === 70);
    expect(read).toHaveBeenCalledTimes(1);

    // Positive control: the same three changes in three reads are three appraisals.
    for (const hp of [60, 50, 40]) {
      socket.write(`[HP=${hp}]:\r\n`);
      await until(() => manager!.character.vitals.hp === hp);
    }
    expect(read).toHaveBeenCalledTimes(4);
  });
});
