/**
 * The engine's transport layer: one connection, over Telnet or SSH (`wire.ts`,
 * `ssh.ts`), and the decode pipeline that turns its bytes into terminal-ready
 * text.
 *
 * Deliberately knows nothing about Electron, IPC or game grammar, so it can be
 * driven from a test harness or a headless process.
 */
import { EventEmitter } from 'node:events';
import iconv from 'iconv-lite';

import { sshWire, type SshAccess } from './ssh';
import { TelnetParser } from './TelnetParser';
import { telnetWire, type Framing, type Wire, type WireSocket } from './wire';
import { CursorReport, type TerminalQuery } from './cursorReport';
import {
  applyQuirks,
  splitTrailingEscape,
  DEFAULT_QUIRKS,
  type QuirkOptions
} from './stream-quirks';
import {
  dialledAddress,
  type ConnectionTarget,
  type NegotiatedOptions,
  type StreamEncoding,
  type TelnetEvent,
  type TerminalSize
} from '../../shared/types';
import { deadline, type Deadline } from '../app/deadline';
import { tuning } from '../app/tuning';

/**
 * The dial a `disconnect()` cut short. The session says nothing for it, because
 * the socket's own `close` follows and reports the end.
 */
export class DialCancelled extends Error {}

/** A dial nothing answered within the connect timeout. */
export class DialUnanswered extends Error {}

export interface TelnetClientEvents {
  /** Socket is open; Telnet negotiation may still be in flight. */
  connect: [];
  /** `host` resolved to `address`, before the dial goes out. Not raised for a literal address. */
  resolved: [host: string, address: string];
  /** Decoded, quirk-adjusted text ready for the terminal. */
  data: [text: string];
  /** Raw payload bytes, framing removed — the parser's input, pre-decode. */
  bytes: [payload: Buffer];
  /** A prompt boundary signalled by the server via GA or EOR. */
  prompt: [];
  /** A Telnet negotiation exchange, for diagnostics. */
  telnet: [event: TelnetEvent];
  /** Connection closed. `graceful` is false when the peer or network dropped it. */
  close: [graceful: boolean];
  error: [error: Error];
}

/**
 * Default geometry reported over NAWS before the renderer has measured itself.
 * 80x24 is what every BBS expects, so it is a safe opening bid.
 */
const FALLBACK_SIZE: TerminalSize = { cols: 80, rows: 24 };

export declare interface TelnetClient {
  on<K extends keyof TelnetClientEvents>(
    event: K,
    listener: (...args: TelnetClientEvents[K]) => void
  ): this;
  emit<K extends keyof TelnetClientEvents>(event: K, ...args: TelnetClientEvents[K]): boolean;
}

export class TelnetClient extends EventEmitter {
  private wire: Wire | null = null;
  /** What a dial over SSH logs in with and trusts. Absent, a realm reached by SSH cannot be dialled. */
  private ssh: SshAccess | null = null;
  /**
   * Where the current socket is: dialling until its `connect` fires, open until
   * it closes or this side lets go of it. `socket` alone cannot say this: a
   * socket still dialling exists and is not destroyed, and a key pressed
   * mid-dial read as sent and armed `LinkWatch` (todo 22).
   */
  private link: 'none' | 'dialling' | 'open' = 'none';
  /** The connection's framing, the last one's once it has closed: what it agreed stays on the Link card. */
  private framing: Framing = new TelnetParser();
  private encoding: StreamEncoding = 'cp437';
  /**
   * One stateful decoder per connection: a socket read can end inside a UTF-8
   * character, and decoding each read alone would turn its halves into two U+FFFD.
   */
  private decoder: ReturnType<typeof iconv.getDecoder> = iconv.getDecoder(this.encoding);
  private quirks: QuirkOptions;

  /** Trailing fragment of an incomplete escape sequence, carried between chunks. */
  private escapeCarry = '';
  private size: TerminalSize = { ...FALLBACK_SIZE };
  /** Last geometry actually put on the wire, so repeats are not resent. */
  private reported: TerminalSize | null = null;
  private nawsTimer: NodeJS.Timeout | null = null;
  /** Where the server has put the cursor, for its `ESC[6n`; one per connection. */
  private cursor = new CursorReport(() => this.size);
  /** Set on an explicit `disconnect()` so `close` can report a graceful exit. */
  private closingIntentionally = false;
  /** Identifies the current socket so late events from a replaced socket are ignored. */
  private connectionGeneration = 0;
  /**
   * Fails the `connect()` still dialling. A hang-up mid-dial moves the
   * generation on, so the dial's own handlers ignore what the socket does next
   * and would otherwise leave the promise pending for good.
   */
  private cancelDial: ((reason: Error) => void) | null = null;

  /**
   * How long to wait for the socket to open. See `tuning.net.connectTimeoutMs`.
   *
   * Injectable so the deadline can be driven in a test: a real unanswered SYN
   * cannot be produced on demand against the one realm this project dials, so
   * the alternative is not testing the one path that exists to stop the client
   * wedging.
   */
  private readonly connectTimeoutMs: number;

  constructor(
    quirks: QuirkOptions = DEFAULT_QUIRKS,
    connectTimeoutMs = tuning().net.connectTimeoutMs
  ) {
    super();
    this.quirks = quirks;
    this.connectTimeoutMs = connectTimeoutMs;
  }

  useSsh(access: SshAccess | null): void {
    this.ssh = access;
  }

  private get socket(): WireSocket | null {
    return this.wire?.socket ?? null;
  }

  /** The socket has opened and not closed since. A dial still under way is not connected. */
  get connected(): boolean {
    return this.link === 'open';
  }

  /** A dial is under way: there is a socket and it has not opened yet. */
  get dialling(): boolean {
    return this.link === 'dialling';
  }

  get negotiated(): NegotiatedOptions {
    return {
      localEnabled: this.framing.localEnabled,
      remoteEnabled: this.framing.remoteEnabled,
      binary: this.framing.binary,
      suppressGoAhead: this.framing.suppressGoAhead,
      remoteEcho: this.framing.remoteEcho
    };
  }

  /**
   * Opens the connection. Resolves once the socket is writable; Telnet option
   * negotiation continues asynchronously afterwards and is reported via events.
   */
  connect(target: ConnectionTarget): Promise<void> {
    this.disconnect();
    const generation = ++this.connectionGeneration;

    this.encoding = target.encoding;
    this.decoder = iconv.getDecoder(target.encoding);
    this.escapeCarry = '';
    this.reported = null;
    this.closingIntentionally = false;
    if (this.nawsTimer) {
      clearTimeout(this.nawsTimer);
      this.nawsTimer = null;
    }
    this.cursor = new CursorReport(() => this.size);

    return new Promise((resolve, reject) => {
      // A fresh wire per connection, its framing with it: option state must
      // never leak across sessions, which is how negotiation loops appear on
      // reconnect.
      const wire = this.wireTo(target);
      const { socket } = wire;
      this.wire = wire;
      this.framing = wire.framing;
      this.link = 'dialling';

      // Which address the name went to, so a dial deadline can be told apart
      // from a stale dynamic-DNS answer (todo 22). A failed lookup is reported
      // by the `error` that follows it.
      socket.once('lookup', (error: Error | null, address: string) => {
        if (generation !== this.connectionGeneration || error !== null) return;
        this.emit('resolved', target.host, address);
      });

      socket.on('note', (summary: string) => {
        if (generation !== this.connectionGeneration) return;
        this.emit('telnet', { at: Date.now(), direction: 'in', summary });
      });

      /*
       * The dial has a deadline of its own.
       *
       * A host that refuses gives us `ECONNREFUSED` immediately, but one that
       * silently drops the SYN — a firewall, a dead address on a live subnet —
       * gives us nothing at all until the OS gives up, which on Linux is around
       * two minutes. Nothing here settled in the meantime: the promise stayed
       * pending, the session stayed in `connecting`, and every further
       * Connect was refused. The client was wedged with no way back except
       * restarting it.
       *
       * `socket.setTimeout` is the wrong tool: that is an *idle* timeout, and
       * it would fire during any quiet moment of a game the player is still
       * playing. This one covers the dial and nothing else — it is cleared the
       * moment the socket connects or fails.
       *
       * Judged after the input waiting out a stall of this process is read
       * (`deadline`), so a `connect` the busy thread had not yet seen counts.
       */
      let dialTimer: Deadline | null = deadline(this.connectTimeoutMs, () => {
        if (generation !== this.connectionGeneration) return;
        dialTimer = null;
        this.cancelDial = null;
        socket.removeListener('connect', onConnect);
        socket.removeListener('error', onConnectError);
        this.teardown();
        reject(
          new DialUnanswered(
            `No answer from ${dialledAddress(target)} after ${this.connectTimeoutMs / 1000}s.`
          )
        );
      });

      /** Deterministic cleanup for the dial deadline, whichever way it ends. */
      const clearDial = (): void => {
        dialTimer?.clear();
        dialTimer = null;
      };

      this.cancelDial = (reason) => {
        clearDial();
        this.cancelDial = null;
        reject(reason);
      };

      const onConnectError = (error: Error): void => {
        if (generation !== this.connectionGeneration) return;
        clearDial();
        this.cancelDial = null;
        socket.removeListener('connect', onConnect);
        this.teardown();
        reject(error);
      };

      const onConnect = (): void => {
        if (generation !== this.connectionGeneration) return;
        clearDial();
        this.cancelDial = null;
        socket.removeListener('error', onConnectError);
        this.link = 'open';
        /*
         * Guarded, because `EventEmitter` *throws* on an `error` event with no
         * listener -- and in the main process that is not a rejected promise,
         * it is the application going away.
         *
         * There is a real window for it: `disconnect()` calls `end()` and only
         * destroys the socket 250 ms later, so a peer that resets the
         * connection in between arrives after the owner has stopped listening.
         * A socket error during teardown is not news -- `close` already
         * reports the disconnection -- so dropping it is correct as well as
         * safe.
         */
        socket.on('error', (error: Error) => {
          if (generation !== this.connectionGeneration) return;
          if (this.listenerCount('error') > 0) this.emit('error', error);
        });
        this.emit('connect');
        resolve();
      };

      socket.once('error', onConnectError);
      socket.once('connect', onConnect);

      socket.on('data', (chunk: Buffer) => {
        if (generation === this.connectionGeneration) this.ingest(chunk);
      });
      socket.on('close', () => {
        // A deliberate disconnect invalidates the generation too, but its
        // close still belongs to the current socket and must reach the
        // session. Only suppress a close from a socket that was replaced.
        if (generation !== this.connectionGeneration && this.socket !== socket) {
          socket.removeAllListeners();
          socket.destroy();
          return;
        }
        const graceful = this.closingIntentionally;
        this.teardown();
        this.emit('close', graceful);
      });
    });
  }

  disconnect(): void {
    if (!this.socket) return;
    this.cancelDial?.(new DialCancelled());
    this.connectionGeneration++;
    this.closingIntentionally = true;
    const socket = this.socket;
    // A dial has no FIN to wait for: a socket ended mid-dial would still open
    // when the far end answered, and then hang up on it.
    const dialling = this.link === 'dialling';
    this.link = 'none';
    if (dialling) {
      socket.destroy();
      return;
    }
    socket.end();
    // `end()` waits for the FIN handshake; destroy on the next tick guarantees
    // the socket is gone even if the peer never replies.
    setTimeout(() => socket.destroy(), tuning().net.destroyDelayMs).unref();
  }

  /**
   * Closes a socket this client has decided is **dead**, as a loss.
   *
   * The one difference from `disconnect()` is what `close` then reports:
   * `closingIntentionally` stays false, so `SessionManager` reads it as a
   * socket that went without anybody on this side asking — which is the only
   * thing `Reconnect` dials back. A dead link that were hung up gracefully
   * would leave the character standing in the realm and the client sitting at
   * a closed socket it had promised to redial.
   *
   * Destroyed rather than `end()`ed: a FIN needs the far end to be there, and
   * the whole premise of calling this is that it is not.
   */
  abandon(): void {
    if (!this.socket) return;
    this.link = 'none';
    this.socket.destroy();
  }

  /**
   * Sends user input. Accepts either whole lines or single keystrokes.
   *
   * Two NVT normalisations happen here rather than in the UI, because they are
   * protocol concerns: a lone CR becomes the RFC 854 CR LF end-of-line (one CR
   * again over SSH, `Framing.encode`), and DEL
   * (what browsers emit for Backspace) becomes BS (what these servers expect).
   *
   * False, and nothing written, unless the socket has opened: Node buffers a
   * write to a socket still dialling and sends it on open, so a key pressed
   * mid-dial would reach a login screen nobody had seen yet.
   */
  send(text: string): boolean {
    if (!this.connected || this.socket === null) return false;
    const normalised = text.replace(/\r(?!\n)/g, '\r\n').replace(/\x7f/g, '\b');
    const encoded = iconv.encode(normalised, this.encoding);
    this.socket.write(this.framing.encode(encoded.toString('latin1')));
    return true;
  }

  /**
   * Records new terminal geometry and reports it over NAWS if negotiated.
   *
   * Deduplicated against the last reported geometry: the session replays the
   * current size on connect, and the renderer reports on every layout change,
   * so without this the server and the diagnostics log both see redundant
   * updates.
   */
  resize(size: TerminalSize): void {
    this.size = size;
    if (!this.connected) return;

    if (this.nawsTimer) clearTimeout(this.nawsTimer);
    this.nawsTimer = setTimeout(() => this.flushWindowSize(), tuning().net.nawsCoalesceMs);
    this.nawsTimer.unref?.();
  }

  // ---------------------------------------------------------------- internals

  /** Puts the settled geometry on the wire, if it differs from the last report. */
  private flushWindowSize(): void {
    this.nawsTimer = null;
    if (!this.connected || this.wire === null) return;

    const size = this.size;
    if (this.reported?.cols === size.cols && this.reported.rows === size.rows) return;

    const summary = this.wire.resize(size);
    if (summary === null) return;

    this.reported = { ...size };
    // Emitted here rather than inside the parser because this path is driven by
    // the UI, not by anything arriving on the wire — but the diagnostics pane
    // must still show it, or the log silently under-reports what we sent.
    this.emit('telnet', { at: Date.now(), direction: 'out', summary });
  }

  private wireTo(target: ConnectionTarget): Wire {
    if (target.sshPort !== undefined) {
      if (this.ssh === null) throw new Error('a realm reached by SSH, and nothing to log in with');
      return sshWire({ host: target.host, sshPort: target.sshPort }, this.ssh, this.size);
    }
    return telnetWire(target, {
      terminalTypes: ['ANSI', 'XTERM-256COLOR', 'UNKNOWN'],
      charset: this.encoding === 'cp437' ? 'CP437' : 'UTF-8',
      // The parser calls this when it agrees to perform NAWS and reports the
      // size itself. Recording it here keeps the dedupe in `resize` honest, so
      // the session replaying the current geometry on connect does not put a
      // duplicate report on the wire.
      getWindowSize: () => {
        this.reported = { ...this.size };
        return this.size;
      }
    });
  }

  private ingest(chunk: Buffer): void {
    const result = this.framing.receive(chunk);

    for (const event of result.events) this.emit('telnet', event);
    if (result.reply.length > 0 && this.socket && !this.socket.destroyed) {
      this.socket.write(result.reply);
    }

    if (result.data.length > 0) {
      this.emit('bytes', result.data);

      // Decode after framing removal, never before: an IAC byte inside a CP437
      // decode would otherwise become a printable glyph.
      const decoded = this.decoder.write(result.data);
      const combined = this.escapeCarry + decoded;
      const { emit, hold } = splitTrailingEscape(combined);
      this.escapeCarry = hold;

      if (emit.length > 0) {
        // Counted on the painted text: the clear-screen rewrite homes the cursor.
        const painted = applyQuirks(emit, this.quirks);
        for (const query of this.cursor.feed(painted)) this.answer(query);
        this.emit('data', painted);
      }
    }

    for (let i = 0; i < result.promptMarks.length; i += 1) this.emit('prompt');
  }

  /** Writes the connection's answer to a terminal query, and reports either way. */
  private answer(query: TerminalQuery): void {
    const asked = printable(query.asked);
    if (query.answer !== null && this.socket && !this.socket.destroyed) {
      this.socket.write(this.framing.encode(query.answer));
      this.emit('telnet', {
        at: Date.now(),
        direction: 'out',
        summary: `${printable(query.answer)} for ${asked}`
      });
      return;
    }
    this.emit('telnet', { at: Date.now(), direction: 'in', summary: `${asked} left unanswered` });
  }

  private teardown(): void {
    if (this.nawsTimer) {
      clearTimeout(this.nawsTimer);
      this.nawsTimer = null;
    }
    this.link = 'none';
    if (!this.socket) return;
    this.socket.removeAllListeners();
    this.socket.destroy();
    this.wire = null;
  }
}

/** A control sequence as it reads in the diagnostics: `ESC[6n`. */
function printable(sequence: string): string {
  return sequence.replace(/\x1b/g, 'ESC');
}
