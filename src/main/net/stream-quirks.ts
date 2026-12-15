/**
 * Presentation shims for quirks of the MajorMUD-era server stream.
 *
 * These are deliberately isolated from the Telnet layer and from the parser:
 * they exist only so the terminal renders the way a 1990s DOS terminal did.
 * Each one is salvaged from `megamind-client`, where it was discovered the hard
 * way, and each is documented with the symptom it cures.
 */

import { tuning } from '../app/tuning';

export interface QuirkOptions {
  /**
   * Home the cursor after a clear-screen.
   *
   * MajorMUD emits a bare `ESC[2J` with no cursor-home for screens like
   * "train stats" and the realm's logo on entry. A DOS terminal drew the new
   * screen from the top; xterm leaves the cursor where it was, so the screen
   * renders vertically misaligned. What was on screen before the clear goes to
   * the backscroll through xterm's `scrollOnEraseInDisplay` (`TerminalView`).
   * Newlines written before the clear lost every row above the 40th on a
   * console taller than that.
   */
  homeOnClear: boolean;
}

export const DEFAULT_QUIRKS: QuirkOptions = {
  homeOnClear: true
};

/**
 * The in-place prompt repaint sequence, as a literal.
 *
 * The server rewrites its status line by emitting this — move 79 columns left,
 * erase to end of line — rather than a newline. That is a *framing* fact, not a
 * display one: the terminal must keep rendering it as the in-place repaint the
 * server intended, while the parser needs it treated as a line break. It is
 * therefore consumed by `LineTokenizer`, not rewritten here.
 *
 * An earlier `splitPromptRepaint` option lived in this file, defaulted to true,
 * and was never read by `applyQuirks`. It has been removed rather than
 * implemented: rewriting the stream for the terminal's benefit would have been
 * the wrong fix.
 */
export const PROMPT_REPAINT = '\x1B[79D\x1B[K';

const CLEAR_SCREEN = /\x1B\[2J/g;

/**
 * Rewrites decoded terminal text according to the enabled quirks.
 *
 * Purely a function of its input, so the caller owns all buffering.
 */
export function applyQuirks(text: string, quirks: QuirkOptions): string {
  if (!quirks.homeOnClear) return text;
  // `ESC[H` after the clear homes the cursor, which the server omits.
  return text.replace(CLEAR_SCREEN, '\x1B[2J\x1B[H');
}

/**
 * Splits a trailing, incomplete ANSI escape sequence off the end of a chunk.
 *
 * The socket hands us arbitrary fragments, and a sequence split across two
 * chunks would otherwise defeat {@link applyQuirks} and any line tokenizer that
 * strips ANSI. Returns the text safe to emit now plus the fragment to prepend
 * to the next chunk.
 */
// Compiled once: this runs on every chunk the socket delivers.
/**
 * A CSI up to the byte that ends it: its parameters, then its intermediates
 * (ECMA-48). Shared with `cursorReport.ts`, which must agree on where one ends.
 */
export const CSI_HEAD = /\x1B\[([0-?]*)([ -/]*)/;
/** An OSC sequence, terminated with BEL or ST. */
export const OSC = /\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/;
/**
 * A CSI is over at the first byte past its parameters and intermediates: its
 * final byte, or a control byte the server sent instead. The Major BBS's RIP
 * probe is `ESC[!` then `\b`, and held as partial it waited for the next chunk.
 */
const COMPLETE_CSI = new RegExp(`^${CSI_HEAD.source}[^0-?\\x20-/]`);
/** A complete two-character escape (e.g. ESC c, ESC 7) is also finished. */
const COMPLETE_TWO_CHAR = /^\x1B[^[\]]/;
const COMPLETE_OSC = new RegExp(`^${OSC.source}`);

export function splitTrailingEscape(text: string): { emit: string; hold: string } {
  const start = text.lastIndexOf('\x1B');
  if (start === -1) return { emit: text, hold: '' };

  const tail = text.slice(start);
  if (tail.length > tuning().net.maxPartialEscapeBytes) return { emit: text, hold: '' };

  if (COMPLETE_CSI.test(tail)) return { emit: text, hold: '' };
  if (COMPLETE_TWO_CHAR.test(tail)) return { emit: text, hold: '' };
  if (COMPLETE_OSC.test(tail)) return { emit: text, hold: '' };

  return { emit: text.slice(0, start), hold: tail };
}
