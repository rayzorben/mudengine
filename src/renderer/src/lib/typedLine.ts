/**
 * The line a player types at the statline, kept here until Enter and then
 * sent whole (`terminal.lineOnEnter`). The realm sees no half-typed line, so
 * it prints over nothing and automation's commands go out between the keys.
 *
 * A line starts only where the realm reads commands: after a chunk main marks
 * `StreamChunk.prompt`, or at a line's start with a statline seen and no other
 * prompt since. At a login, a menu, a pager or a password every key is sent
 * as typed. Once a line is started every key edits it until Enter, Escape or
 * the last erase. Pure: the console draws the line (`lib/typedLineDraw.ts`).
 * `mudengine-ui` › *A line typed at the statline is sent at Enter*.
 */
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
  /** `limit` is the most characters a line holds; a key past it is dropped. */
  constructor(private readonly limit: number) {}

  private text = '';
  private where: Where = 'elsewhere';
  /** A statline was the last prompt the realm printed, so a line's start is still the game's. */
  private inGame = false;

  /** The line kept so far. */
  get line(): string {
    return this.text;
  }

  /** A key or run the player produced: what to send for it, the kept line edited. */
  typed(data: string): Typed {
    // An arrow, a function key: the realm's own, and only with no line kept.
    if (data.length > 1 && data.startsWith(ESCAPE)) {
      return { send: this.text === '' ? data : '', entered: false };
    }
    /*
     * A run pasted onto a kept `gb ` (or `-`, `gos `, `>Soul `) goes out a
     * line each on that channel. The kept line never reached the wire, so
     * main's own split sees no channel named and cannot do it there. Each
     * prefixed line is kept and capped here as typed keys are.
     */
    const run = splitOntoChannel(this.text, data) ?? data;
    let send = '';
    let entered = false;
    let last = '';
    for (const key of run) {
      const lineFeed = key === '\n' && last === '\r';
      last = key;
      // A pasted CR LF is one Enter.
      if (lineFeed) continue;
      if (ENTER.test(key)) {
        if (this.text === '') send += key;
        else {
          send += `${this.text}\r`;
          this.text = '';
          entered = true;
        }
      } else if (this.text === '' && !this.starts(key)) send += key;
      else if (ERASE_KEY.test(key)) this.text = [...this.text].slice(0, -1).join('');
      else if (key === ESCAPE || key === CLEAR_LINE) this.text = '';
      else if (key >= ' ' && [...this.text].length < this.limit) this.text += key;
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
    const text = this.text;
    this.text = '';
    return text;
  }

  /** The console shows another connection's text now: nothing says where the cursor is. */
  reset(): void {
    this.where = 'elsewhere';
    this.inGame = false;
  }

  /** Whether `key`, typed with no line kept, starts one. */
  private starts(key: string): boolean {
    return key >= ' ' && !ERASE_KEY.test(key) && this.where !== 'elsewhere';
  }
}
