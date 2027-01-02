/**
 * What `TelnetClient` needs of a connection, whichever protocol carries it: a
 * socket, how the protocol frames the game's bytes, and how the window's size
 * is told. Telnet's is here; SSH's is `ssh.ts`.
 */
import type { EventEmitter } from 'node:events';
import net from 'node:net';

import { TelnetParser, type TelnetParserOptions, type TelnetParseResult } from './TelnetParser';
import type { ConnectionTarget, NegotiatedOptions, TerminalSize } from '../../shared/types';

/**
 * The events are `net.Socket`'s: `lookup`, `connect` once the game can be
 * written to, `data`, `error` and `close`. SSH adds `note`, a line for the
 * diagnostics about what the two ends agreed.
 */
export interface WireSocket extends Pick<
  EventEmitter,
  'on' | 'once' | 'removeListener' | 'removeAllListeners'
> {
  readonly destroyed: boolean;
  write(bytes: Buffer): unknown;
  end(): unknown;
  destroy(): unknown;
}

/** One protocol's framing of the game's bytes, both ways. */
export interface Framing extends NegotiatedOptions {
  receive(chunk: Buffer): TelnetParseResult;
  /** Text already encoded, a latin1 character a byte, as it goes on the wire. */
  encode(text: string): Buffer;
}

export interface Wire {
  readonly socket: WireSocket;
  readonly framing: Framing;
  /** Tells the server the window's size; what was sent, for the diagnostics, or null where it was not. */
  resize(size: TerminalSize): string | null;
}

/** A plain TCP socket with Telnet on it. */
export function telnetWire(target: ConnectionTarget, options: TelnetParserOptions): Wire {
  const socket = net.createConnection({ host: target.host, port: target.port });
  // Nagle batches our single-keystroke writes into 40ms clumps, which is
  // fatal for a game where round timing matters.
  socket.setNoDelay(true);
  const framing = new TelnetParser(options);
  return {
    socket,
    framing,
    resize: (size) => {
      const report = framing.windowSizeReport(size);
      if (report.length === 0) return null;
      socket.write(report);
      return `SB NAWS ${size.cols}x${size.rows} SE`;
    }
  };
}
