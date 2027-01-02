/**
 * The order things reach the console in. The console is the server's surface:
 * what the client has to say is a pill over it (`MessagePill`). A marked room
 * name, the kept line and the server's own bytes all reach one terminal, which
 * parses them on its own schedule, so who writes next is decided here, where a
 * test can reach it without a canvas.
 */

/**
 * The terminal's one saved cursor, kept and put back. Everything the client
 * draws around the realm's text shares the slot, so each save is restored
 * before the next thing is written.
 */
export const SAVE_CURSOR = '\x1b7';
export const RESTORE_CURSOR = '\x1b8';

/** The part of a terminal a writer drives: bytes in, and a word when they land. */
export interface ConsoleTarget {
  write(data: string, parsed?: () => void): void;
}

/** Everything written to one console, in the order it was asked for. */
export interface ConsoleWriter {
  /** Append text. `parsed` is called once the terminal has read it. */
  write(text: string, parsed?: () => void): void;
  /**
   * Run `act` at the one moment the buffer answers for what is on screen:
   * everything queued before it has been parsed and nothing after it has been
   * written yet. Whatever `act` writes goes **straight to the terminal**, not
   * back through the writer — a write queued from here would land behind
   * whatever arrived while the flush was in the air, which is the very thing
   * this exists to prevent.
   */
  settled(act: () => void): void;
}

/**
 * The one queue everything on the console goes through.
 *
 * xterm parses on a later task: `write` puts bytes in its own queue and
 * returns, and the callback is what says they have been read. Anything that
 * needs to know *where on the screen* a line landed, as a marker for a room's
 * name does, therefore has to wait for that callback. While it waits, the next chunk off the socket
 * calls `write` again and goes into xterm's queue **ahead** of the line still
 * waiting to be written.
 *
 * That is what put a room's name inside the prompt above it. A room block is
 * cut into segments so its name can be marked; the prompt that followed it
 * arrived two milliseconds later — ten of forty-four room blocks in one
 * recorded session had a chunk that close behind them — and the name was
 * painted after the prompt instead of over it, with the glyph and the buttons
 * measured for a column the text no longer started at. It showed only while
 * the *client* was driving, because xterm parses the first write after a
 * keystroke synchronously: walking a route showed it and walking by hand did
 * not.
 *
 * So there is one writer and everything funnels through it: chunks,
 * the kept line, the reset between two characters. Plain text costs nothing:
 * it is queued and written in the same turn. Only what must read the screen
 * pays for a flush.
 */
export function consoleWriter(term: ConsoleTarget): ConsoleWriter {
  const queue: Array<(done: () => void) => void> = [];
  /** A task is in the air, so nothing behind it may be written yet. */
  let busy = false;

  const pump = (): void => {
    if (busy) return;
    busy = true;
    for (let task = queue.shift(); task; task = queue.shift()) {
      /*
       * A task that finishes in the same turn — which is all a plain write
       * does — is dequeued by this loop rather than by calling back into
       * `pump`, so a burst of a thousand chunks costs a thousand iterations
       * and not a thousand stack frames.
       */
      let handed = false;
      let inTurn = true;
      task(() => {
        if (handed) return;
        handed = true;
        if (inTurn) return;
        busy = false;
        pump();
      });
      inTurn = false;
      if (!handed) return;
    }
    busy = false;
  };

  const push = (task: (done: () => void) => void): void => {
    queue.push(task);
    pump();
  };

  return {
    write: (text, parsed) =>
      push((done) => {
        term.write(text, parsed);
        done();
      }),
    settled: (act) =>
      push((done) => {
        term.write('', () => {
          act();
          done();
        });
      })
  };
}
