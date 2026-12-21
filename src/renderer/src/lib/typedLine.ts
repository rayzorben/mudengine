/**
 * The line a player types at the statline, kept here until Enter and then
 * sent whole (`terminal.lineOnEnter`). The realm sees no half-typed line, so
 * it prints over nothing and automation's commands go out between the keys.
 *
 * A line starts only where the realm reads commands: after a chunk main marks
 * `StreamChunk.prompt`, or at a line's start with a statline seen and no other
 * prompt since. At a login, a menu, a pager or a password every key is sent
 * as typed. Once a line is started every key edits it at its caret until
 * Enter, Escape or the last erase. Up and Down recall the lines entered here,
 * which automation's commands never are, on every realm alike. Pure: the
 * console draws the line (`lib/typedLineDraw.ts`).
 * `mudengine-ui` › *A line typed at the statline is sent at Enter*.
 */
import { recalled, remembered } from './lineHistory';
import { lineEdit, type LineEdit } from './lineKeys';
import { ENTER, ERASE_KEY, visible } from './localEcho';
import { unstamped } from '@shared/stamps';
import { splitOntoChannel } from '@shared/talk';
import { withoutSgr } from '@shared/template';

/** What one key or pasted run came to. */
export interface Typed {
  /** The bytes to send now: a finished line with its Enter, or the keys as typed; `''` for none. */
  readonly send: string;
  /** Whether a kept line was sent, so what is drawn of it waits for the realm's echo. */
  readonly entered: boolean;
}

const ESCAPE = '\x1b';
const CLEAR_LINE = '\x15';

/** Where the cursor was left by the last text the realm printed. */
type Where = 'statline' | 'lineStart' | 'elsewhere';

export class TypedLine {
  /**
   * `limit` is the most characters a line holds; a key past it is dropped.
   * `remember` is the most entered lines Up reaches back through.
   */
  constructor(
    private readonly limit: number,
    private readonly remember: number
  ) {}

  /** The kept line as characters, so an edit never splits a surrogate pair. */
  private chars: readonly string[] = [];
  /** Where the next key goes, in characters from the line's start. */
  private at = 0;
  /** The lines entered here, newest first, and where Up and Down are in them (`lib/lineHistory.ts`). */
  private history: readonly string[] = [];
  private recall = -1;
  private where: Where = 'elsewhere';
  /** A statline was the last prompt the realm printed, so a line's start is still the game's. */
  private inGame = false;

  /** The line kept so far. */
  get line(): string {
    return this.chars.join('');
  }

  /** Where the caret is in the line, in characters from its start. */
  get caret(): number {
    return this.at;
  }

  /** A key or run the player produced: what to send for it, the kept line edited. */
  typed(data: string): Typed {
    if (data.length > 1 && data.startsWith(ESCAPE)) {
      const edit = lineEdit(data);
      /*
       * An arrow at a menu or a pager is the realm's own; at the statline it
       * is the line's, so MajorMUD, which recalls nothing, and Paradigm, which
       * recalls what automation sent too, both get the player's own lines.
       * A function key is the realm's, and only with no line kept.
       */
      if (this.chars.length === 0 && (edit === null || this.where === 'elsewhere')) {
        return { send: data, entered: false };
      }
      if (edit !== null) this.edit(edit);
      return { send: '', entered: false };
    }
    /*
     * A run pasted onto a kept `gb ` (or `-`, `gos `, `>Soul `) goes out a
     * line each on that channel. The kept line never reached the wire, so
     * main's own split sees no channel named and cannot do it there. Each
     * prefixed line is kept and capped here as typed keys are.
     */
    const run = splitOntoChannel(this.line, data) ?? data;
    let send = '';
    let entered = false;
    let last = '';
    for (const key of run) {
      const lineFeed = key === '\n' && last === '\r';
      last = key;
      // A pasted CR LF is one Enter.
      if (lineFeed) continue;
      if (ENTER.test(key)) {
        if (this.chars.length === 0) send += key;
        else {
          send += `${this.line}\r`;
          this.history = remembered(this.history, this.line, this.remember);
          this.put([]);
          entered = true;
        }
      } else if (this.chars.length === 0 && !this.starts(key)) send += key;
      else if (ERASE_KEY.test(key)) {
        if (this.at > 0) this.put(this.chars.toSpliced(this.at - 1, 1), this.at - 1);
      } else if (key === ESCAPE || key === CLEAR_LINE) this.put([]);
      else if (key >= ' ' && this.chars.length < this.limit) {
        this.put(this.chars.toSpliced(this.at, 0, key), this.at + 1);
      }
    }
    return { send, entered };
  }

  /** A chunk from main, as handed to the console. */
  arrived(text: string, prompt: boolean): void {
    if (!visible(text)) return;
    if (prompt) {
      this.where = 'statline';
      this.inGame = true;
    } else if (/\n$/.test(withoutSgr(unstamped(text)))) {
      this.where = this.inGame ? 'lineStart' : 'elsewhere';
    } else {
      this.where = 'elsewhere';
      this.inGame = false;
    }
  }

  /** The kept line given up unsent, for the caller to send as typed: the setting was turned off. */
  release(): string {
    const text = this.line;
    this.put([]);
    return text;
  }

  /** The console shows another connection's text now: nothing says where the cursor is. */
  reset(): void {
    this.where = 'elsewhere';
    this.inGame = false;
  }

  /** The line edited by a key: typing it leaves the history, as the Talk box's does. */
  private put(chars: readonly string[], at = chars.length): void {
    this.chars = chars;
    this.at = at;
    this.recall = -1;
  }

  private edit(edit: LineEdit): void {
    const end = this.chars.length;
    switch (edit) {
      case 'older':
      case 'newer': {
        const next = recalled(this.recall, edit === 'older' ? 1 : -1, this.history.length);
        if (next === this.recall) return;
        this.put(next < 0 ? [] : [...(this.history[next] ?? '')]);
        this.recall = next;
        return;
      }
      case 'left':
        this.at = Math.max(0, this.at - 1);
        return;
      case 'right':
        this.at = Math.min(end, this.at + 1);
        return;
      case 'wordLeft':
        this.at = this.wordStart();
        return;
      case 'wordRight':
        this.at = this.wordEnd();
        return;
      case 'home':
        this.at = 0;
        return;
      case 'end':
        this.at = end;
        return;
      case 'delete':
        if (this.at < end) this.put(this.chars.toSpliced(this.at, 1), this.at);
        return;
      default: {
        const never: never = edit;
        return never;
      }
    }
  }

  /** The start of the word before the caret, over the spaces between. */
  private wordStart(): number {
    let at = this.at;
    while (at > 0 && this.chars[at - 1] === ' ') at -= 1;
    while (at > 0 && this.chars[at - 1] !== ' ') at -= 1;
    return at;
  }

  /** The end of the word after the caret, over the spaces between. */
  private wordEnd(): number {
    let at = this.at;
    while (at < this.chars.length && this.chars[at] === ' ') at += 1;
    while (at < this.chars.length && this.chars[at] !== ' ') at += 1;
    return at;
  }

  /** Whether `key`, typed with no line kept, starts one. */
  private starts(key: string): boolean {
    return key >= ' ' && !ERASE_KEY.test(key) && this.where !== 'elsewhere';
  }
}
