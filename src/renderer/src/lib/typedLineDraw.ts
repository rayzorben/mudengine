/**
 * The kept line (`lib/typedLine.ts`) drawn after the statline, on the
 * console's last row. It comes off before anything else is written and goes
 * back after, so the realm's bytes and a notice land on the screen the realm
 * left; where the text no longer ends on a statline, the last one is drawn
 * again under it with the line. A line sent at Enter stays drawn until the
 * realm's echo of it arrives, or `giveUpMs` passes without one.
 *
 * `show`, `lift` and `settle` are called as text is handed to the writer and
 * act at its `settled` moment, in that order, when the buffer answers for
 * what is on screen. An erase and the draw after it are one write, so no
 * frame shows the row without its line.
 * `mudengine-ui` › *A line typed at the statline is sent at Enter*.
 */
import type { Terminal } from '@xterm/xterm';

import { RESTORE_CURSOR as RESTORE, SAVE_CURSOR as SAVE } from './console';
import { visible } from './localEcho';
import { drawnBelow, terminalSurface, type NoticeSurface } from './screenNotices';
import { unstamped } from '@shared/stamps';
import { withoutSgr } from '@shared/template';

/** A buffer line that keeps its place as the console scrolls. */
export interface LineMark {
  /** The buffer line, or -1 once it has left the scrollback. */
  readonly line: number;
  dispose(): void;
}

/** The part of a terminal this reads and writes: the screen as parsed. */
export interface TypedLineSurface extends NoticeSurface {
  /** Marks the buffer line the cursor is on. */
  mark(): LineMark;
}

/** A terminal's active screen as parsed, read when asked; writes go straight to it. */
export function typedLineSurface(term: Terminal): TypedLineSurface {
  return { ...terminalSurface(term), mark: () => term.registerMarker(0) };
}

export interface TypedLineDraw {
  /** The kept line as it is now, with the cursor `caret` characters in; `entered` when the line before it was just sent. */
  show(text: string, entered: boolean, caret: number): void;
  /** Before anything else is written: take the line off the screen. False when none is drawn or kept, and nothing was asked of the writer. */
  lift(): boolean;
  /** After it, where `lift` answered true: draw the line where the cursor was left. */
  settle(): void;
  /** Text handed to the writer: whether it ends on a statline, and that statline. */
  printed(text: string, prompt: boolean): void;
  /** A notice or a page of backscroll was handed to the writer: the cursor is no longer after a statline the realm just printed. */
  moved(): void;
  /** The terminal was reset, and everything on it is gone. */
  forget(): void;
  dispose(): void;
}

const ERASE_BELOW = '\x1b[J';
/** The cursor to screen row `y`, from 0, in the column it is in. */
const toRow = (y: number): string => `\x1b[${y + 1}d`;

/** Where the line is drawn: the row its first cell is on, the statline drawn before it, if any, and the column its text starts in. */
interface Drawn {
  readonly mark: LineMark;
  readonly lead: string;
  /** From the saved row's start, so past the screen's width where the statline wrapped. */
  readonly start: number;
}

/**
 * The cursor from the end of a line just written back to `caret` characters
 * into it, by rows up and a column, so a line that wrapped or scrolled the
 * screen needs nothing of where it was drawn but its starting column.
 * xterm leaves a row filled to its last cell with the cursor on that cell.
 */
function caretMoves(start: number, length: number, caret: number, columns: number): string {
  if (caret >= length) return '';
  const end = start + length;
  const endRow = end % columns === 0 ? end / columns - 1 : Math.floor(end / columns);
  const target = start + caret;
  const up = endRow - Math.floor(target / columns);
  return `${up > 0 ? `\x1b[${up}A` : ''}\x1b[${(target % columns) + 1}G`;
}

export function typedLineDraw(
  surface: () => TypedLineSurface,
  settled: (act: () => void) => void,
  giveUpMs: () => number
): TypedLineDraw {
  /* As handed over: what the queue will have done once it drains. */
  let handed = '';
  /** A sent line may still be drawn, waiting for its echo. */
  let awaiting = false;
  let atStatline = false;
  let statline: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  /* As parsed: what is on the screen now. */
  let text = '';
  let caret = 0;
  let drawn: Drawn | null = null;
  /** What is drawn is a line already sent; the line kept since is drawn once it goes. */
  let sent = false;

  const disarm = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  /** The bytes that take the drawn line off and leave the cursor where it was drawn from. */
  const erase = (screen: TypedLineSurface, at: Drawn): string => {
    const y = at.mark.line - screen.baseY;
    // The saved row is the screen's, and the line may have scrolled it since.
    return `${RESTORE}${at.mark.line < 0 ? '' : toRow(Math.max(0, y))}${ERASE_BELOW}`;
  };

  /** Draws `text` in place of what is drawn, or where the cursor is. */
  const redraw = (prompt: boolean): void => {
    const screen = surface();
    let bytes = '';
    let at = drawn;
    if (at !== null) bytes += erase(screen, at);
    else if (text !== '' && drawnBelow(screen) === null) {
      // A screen the realm drew with the cursor has rows under it that the erase would clear.
      // Mid-line with no statline before the cursor, the realm is still printing.
      const lead = prompt ? '' : screen.cursorX === 0 ? statline : null;
      if (lead !== null) {
        const start = screen.cursorX + [...withoutSgr(lead)].length;
        at = { mark: screen.mark(), lead, start };
      }
    }
    if (at !== null && text === '') {
      at.mark.dispose();
      at = null;
    }
    if (at !== null) {
      const length = [...text].length;
      bytes += `${SAVE}${at.lead}${text}${caretMoves(at.start, length, caret, screen.columns)}`;
    }
    drawn = at;
    if (bytes !== '') screen.write(bytes);
  };

  return {
    show: (next, entered, nextCaret) => {
      handed = next;
      const prompt = atStatline;
      if (entered) {
        awaiting = true;
        disarm();
        timer = setTimeout(() => {
          timer = null;
          awaiting = false;
          settled(() => {
            if (!sent) return;
            sent = false;
            redraw(prompt);
          });
        }, giveUpMs());
      }
      settled(() => {
        text = next;
        caret = nextCaret;
        if (entered && drawn !== null) sent = true;
        if (!sent) redraw(prompt);
      });
    },
    lift: () => {
      if (handed === '' && !awaiting) return false;
      awaiting = false;
      disarm();
      settled(() => {
        sent = false;
        if (drawn === null) return;
        surface().write(erase(surface(), drawn));
        drawn.mark.dispose();
        drawn = null;
      });
      return true;
    },
    settle: () => {
      const prompt = atStatline;
      settled(() => {
        if (text !== '' && !sent) redraw(prompt);
      });
    },
    printed: (written, prompt) => {
      if (!visible(written)) return;
      atStatline = prompt;
      if (prompt) {
        const plain = unstamped(written);
        statline = plain.slice(plain.lastIndexOf('\n') + 1);
      }
    },
    moved: () => {
      atStatline = false;
    },
    forget: () => {
      disarm();
      awaiting = false;
      atStatline = false;
      drawn?.mark.dispose();
      drawn = null;
      sent = false;
    },
    dispose: disarm
  };
}
