/**
 * What the terminal is shown, decided line by line.
 *
 * The terminal used to be fed raw chunks, ahead of and independent of the
 * parser, so that nothing downstream could ever delay a paint. That rule is
 * kept — and this is what it cost to keep it while also being able to
 * *withhold* a line: the terminal is now fed **framed lines**, each one
 * emitted in the same call that framed it, with the unterminated tail
 * forwarded as it arrives. The tokenizer keeps the terminator attached to the
 * line it ends, so concatenating what this emits reproduces the stream byte
 * for byte, in-place status repaints included. Paints are line-granular; a
 * line is painted the moment its terminator arrives, which is the same
 * moment it used to be painted, because the terminator and the line came in
 * the same chunk. See docs/game-behaviour.md and TODO.md, "hideable input and
 * output", for the design this implements.
 *
 * **Why a line can be withheld at all.** The client sends housekeeping on its
 * own behalf — `rm` on every arrival so the map knows where it is, the idle
 * `l` every forty-five seconds — and the answer to each is a screenful nobody
 * asked to read. The server answers commands in the order they were sent and
 * acknowledges each with a status line, so the feed keeps a FIFO of what was
 * sent and whether it was quiet: while the head of the queue is a quiet
 * command, its echo and its answer are withheld; the status line that
 * acknowledges it pops the queue and is always shown, because it is the
 * repaint the terminal's prompt row depends on.
 *
 * Three things a quiet window never withholds:
 *
 * - **Anything the server volunteered.** A monster walking in, somebody
 *   talking, an attack: those arrive in the middle of an answer because that
 *   is when they happened, and they are not the answer. Told apart by block
 *   type (`VOLUNTEERED`), which is why classification is on this path now.
 * - **The repaint marker.** A withheld line that ends in `ESC[79D ESC[K`
 *   still emits the marker, or the prompt row would never be erased and the
 *   next status line would be painted over the old one.
 * - **Anything already painted.** The unterminated tail is forwarded as it
 *   arrives outside a window and held for `PARTIAL_DELAY_MS` inside one; a
 *   line whose head was already forwarded is finished rather than cut off,
 *   because xterm has no "unprint". One more hold, and only with a status
 *   line the player designed (`ui.statline`): a tail that has opened like a
 *   prompt but not closed one waits the same `PARTIAL_DELAY_MS` outside a
 *   window too, so the prompt is drawn once, designed, rather than half raw.
 *   Past the delay it is drawn as it stands. And a tail that already reads
 *   as the header of a listing the client draws is left for the framing, so
 *   the listing is withheld whole.
 *
 * Only what automation sends is ever quiet. The player's own `l` is a thing
 * they asked to see.
 */
import { ANSI_SEQUENCE, stripAnsi } from '../net/LineTokenizer';
import { PROMPT_REPAINT } from '../net/stream-quirks';
import { tuning } from '../app/tuning';
import type { Block, BlockType } from '../../shared/blocks';
import { tailAfterPrompt, type BatchBlock } from '../parse/Classifier';
import { isWholePrompt } from '../parse/patterns';
import type { LineId, LineTerminator, TerminalMark } from '../../shared/types';
import { SGR_RESET } from '../../shared/template';
import { hasSettingField, type DecisionKind } from '../../shared/decisionSettings';
import type { TimedChunk } from '../../shared/stamps';
import { RowTimes, type RowText } from './RowTimes';
import type { LineMarks } from './MarkBook';

/**
 * How long an unterminated tail is held inside a quiet window before it is
 * forwarded anyway.
 *
 * Inside a window the tail is most likely the start of a line that will be
 * withheld once its terminator arrives; forwarding it at once would paint the
 * first half of a line the second half then cannot take back. Outside a
 * window there is no hold at all — a prompt, which is the one line that never
 * gets a terminator, is painted the moment its bytes arrive, exactly as
 * before. This is the whole latency cost of the design, and it is paid only
 * while the client is talking to the server on its own behalf.
 */
export const PARTIAL_DELAY_MS = 40;

/**
 * How long a sent command waits for its acknowledgement before it is written
 * off.
 *
 * Short, because the failure it bounds is the console going dark: a quiet
 * command the server never acknowledges — a menu, a lagged link, a server
 * that has stopped answering — would otherwise withhold everything after it.
 * The realm answers a command in a round trip, so two seconds is ten times
 * the ordinary case and a small fraction of the evening.
 */
export const ABANDON_MS = 2_000;

/**
 * The word a bare Enter answers to in `terminal.quiet.commands`.
 *
 * The client re-reads the room by sending nothing but the terminator
 * (`REREAD_ROOM`), because `l` announces `<name> is looking around the room.`
 * to everybody present. A command with no first word cannot be named in the
 * quiet list by its first word, and a housekeeping read nobody can silence is
 * exactly the reachability problem the quiet list exists to solve — so it is
 * named by this instead. Not a spelling the realm has: nothing sends it, it is
 * only ever matched against.
 */
export const BARE_ENTER = 'enter';

/** Compiled once: `sent` runs for every command that goes out. */
const SPACES = /\s+/;

/**
 * Block types the server volunteers rather than answers with.
 *
 * Shown inside a quiet window because they are not the answer to anything.
 * Kept narrow on purpose: a type left out is shown *outside* a window like
 * everything else, so the cost of omission is a volunteered line hidden for
 * the few hundred milliseconds a quiet command's answer takes — and the cost
 * of a wrong inclusion is an answer line leaking through every time.
 */
export const VOLUNTEERED: ReadonlySet<BlockType> = new Set<BlockType>([
  'mob-hits',
  'mob-misses',
  'mob-arrives-room',
  'mob-leaves-room',
  'user-hits',
  'user-misses',
  'combat-status',
  'attack-refused',
  'attack-ineffective',
  'user-gain-experience',
  'player-enters',
  'player-exits',
  'player-arrives-room',
  'player-leaves-room',
  'player-gets',
  'player-drops',
  'conversation-gossip',
  'conversation-broadcast',
  'conversation-gangpath',
  'conversation-telepath',
  'conversation-page',
  'conversation-auction',
  'conversation-directed',
  'conversation-yell',
  'conversation-local',
  'mob-shouts',
  'heard-movement',
  'player-disconnects',
  'party-invited',
  'party-joined',
  'party-left',
  'party-rank-changed'
]);

export interface FeedSource {
  /** Whether a command word is one the client keeps quiet. */
  isQuiet(command: string): boolean;
  /** Recognises the status line in an unterminated tail, so the window can close early. */
  isStatus(plain: string): boolean;
  now(): number;
  /**
   * The line the client draws in the prompt's place, or null to paint the
   * realm's own. `rendered` replaces the plain characters `[from, to)` of the
   * line, the escape sequences among them and the styling the server leaves
   * standing after them included ({@link afterStyling}); what lies before and
   * after — a leading newline, the echo, the terminator — is painted as sent.
   * Optional: the feed is also driven by tests that design nothing.
   */
  design?(plain: string): PromptDrawing | null;
  /** Whether a design is on, so a prompt still arriving is held for it. */
  designing?(): boolean;
  /**
   * Whether the client draws a block of this type itself (`ui.rewrites`), so
   * a listing's lines are withheld until it completes. Optional, like the
   * design: the feed is also driven by tests that rewrite nothing.
   */
  rewrites?(type: BlockType): boolean;
  /**
   * Whether an unterminated tail already reads as the header of a listing the
   * client draws, so it is left for the framing rather than painted. Optional
   * with `rewrites`.
   */
  opensListing?(plain: string): boolean;
  /**
   * The client's own lines in a completed block's place — a whole listing or
   * one line — or null to paint the realm's own. What comes back ends every
   * line it draws, so whatever follows starts on a row of its own. A single
   * line is asked for once the session has read it ({@link TerminalFeed.line}).
   */
  rewrite?(block: Block | BatchBlock): Emitted | null;
  /**
   * The ids of marked lines (`MarkBook`): one issued for a drawn line's mark,
   * and one let go for a line that is never painted. Absent, a drawing is
   * painted unmarked.
   */
  marks?: Pick<LineMarks, 'issue' | 'forget'>;
}

/**
 * What the classifier said about a framed line, as far as the feed needs it:
 * the line's own block, and which listing was being collected before and
 * after it. A listing opens on its header, and the feed withholds from there
 * while a rewrite wants it; it closes on the line that completes it, which
 * is when the rewrite is drawn — or ends without a block, in which case what
 * was withheld is painted as sent.
 */
export interface LineFacts {
  block: Block;
  batchWas: BlockType | null;
  batchNow: BlockType | null;
  closed?: BatchBlock;
}

/** One line withheld for a listing the client will draw itself. */
interface HeldLine {
  text: string;
  terminator: LineTerminator;
  id?: LineId;
  /** Volunteered by the server mid-listing: painted after the drawn listing, never lost. */
  volunteered: boolean;
}

/** One line the client draws in the realm's place, waiting for the session to read it. */
interface UnreadLine {
  kind: 'line';
  block: Block;
  text: string;
  terminator: LineTerminator;
  id?: LineId;
}

/** A listing that ended on its own last line, waiting for the session to read it. */
interface UnreadListing {
  kind: 'listing';
  block: BatchBlock;
  lines: HeldLine[];
}

/**
 * A prompt that has begun but not finished: the tolerant pattern's own
 * opening, or as much of it as has arrived. themajorbbs cuts a write after
 * `[`, `[H` or `[HP` as well as after the colour (Soul, 2026-11-29: in the OCI
 * captures 630, 996 and 9,449 chunks end on each), and a cut before the `=`
 * painted that much raw.
 */
const PROMPT_OPENING = /^\s*\[(?:HP?=|HP?$|$)/i;

/**
 * A prompt that has closed its bracket and had something written after it.
 *
 * `]` then a non-space character: the server finished the prompt and carried
 * straight on, which is what `tailAfterPrompt` reads on the framed line. The
 * bracket must be closed for this to fire, so `[HP=…,S= (Resting)` — where
 * the parenthesised state precedes the `]` that has not arrived — is not it.
 */
const PROMPT_PASSED = /\][^\s]|\]\s+\S/;

/**
 * Whether a tail has opened like a prompt *and is still being written*: the
 * shape the tolerant pattern begins with, whether or not the rest has
 * arrived. Shared with the idle flush, which must not frame half a prompt as
 * a line any more than the feed may paint half of one — the bearfather BBS
 * writes `[HP=…,S= (Resting)` and ` ]:` a tenth of a second apart
 * (`tuning.session.promptHoldMs`).
 *
 * **A prompt the server has already written past is not still arriving.** The
 * realm appends what it volunteers straight onto the prompt row with no
 * terminator between them (`[HP=127/MA=156]:Broadcast from Mist "dame"`,
 * captures/025 line 313), and that sentence is only framed by the idle flush.
 * Where the prompt is one `STATUS_LINE` accepts, the flush's own early return
 * already released it; where it is not — `[hp=` lower-cased, captures/076, 43
 * times — the buffer read as a prompt still opening and waited
 * `promptHoldMs`. Because `Paint.armIdleFlush` re-arms on every chunk, each further
 * byte from the realm pushed that deadline out again, so on a talkative realm
 * the broadcast reached the Talk card seconds late, or not until the room
 * went quiet. Once the bracket has closed and something follows it, there is
 * nothing left to wait for.
 */
export function promptOpened(plain: string): boolean {
  return PROMPT_OPENING.test(plain) && !PROMPT_PASSED.test(plain);
}
/** A prompt that has closed its bracket and not yet its colon. */
const PROMPT_UNCLOSED = /\]\s*$/;

/** The sequences `stripAnsi` removes, matched in place. */
const ESCAPE = new RegExp(ANSI_SEQUENCE.source, 'y');

/**
 * Where the `count`th plain character of `text` begins, stepping over the
 * escape sequences the plain text has lost — before any escape that follows
 * the character just counted, which is where a design's replacement ends and
 * {@link afterStyling} decides what of it goes with the prompt.
 */
export function rawIndexOf(text: string, count: number): number {
  let seen = 0;
  let at = 0;
  while (at < text.length) {
    if (seen === count) return at;
    ESCAPE.lastIndex = at;
    const escape = ESCAPE.exec(text);
    if (escape) {
      at += escape[0].length;
      continue;
    }
    at += 1;
    seen += 1;
  }
  return text.length;
}

/** A colour or attribute, the one sequence a drawn prompt's ending outlives. */
const STYLING = /\x1B\[[0-9;]*m/y;

/**
 * A tail of nothing but colour, which is how a prompt can begin: MajorBBS
 * sends `ESC[79D ESC[K ESC[0;36m` at the end of one write and the statline
 * text in the next, 2 to 99ms later (Soul, 2026-11-01, 770 of 19,262
 * prompts). Painted, it counts as the prompt's first bytes and the design is
 * lost. A cursor query (`ESC[6n`) is not this and is never held.
 */
const ONLY_STYLING = new RegExp(`^(?:${STYLING.source})+$`);

/**
 * Past the styling the server prints at `at`.
 *
 * The state left standing when a prompt ends is what paints the echo, so on a
 * row the client draws it belongs to the design: a template ending `…]: {cyan}`
 * is asking for what is typed next to be cyan, and both realm families print
 * `ESC[0m` a byte after the colon, which would put it straight back. The drawn
 * line always ends in an SGR of its own — the ending's, or the reset a
 * template with no ending produces — so there is nothing to decide here and no
 * flag to get wrong. Only SGR: a cursor move, an erase and the terminator are
 * the row's own and are painted as sent.
 */
export function afterStyling(text: string, at: number): number {
  let past = at;
  for (;;) {
    STYLING.lastIndex = past;
    const styling = STYLING.exec(text);
    if (!styling) return past;
    past += styling[0].length;
  }
}

/** The client's own line for the plain characters `[from, to)` of a prompt's line. */
export interface PromptDrawing {
  rendered: string;
  from: number;
  to: number;
}

/** `text` with the plain span `[from, to)` drawn as `rendered`, the prompt's styling with it. */
export function drawnOver(text: string, design: PromptDrawing): string {
  const from = rawIndexOf(text, design.from);
  const to = afterStyling(text, rawIndexOf(text, design.to));
  return text.slice(0, from) + design.rendered + text.slice(to);
}

interface Sent {
  command: string;
  quiet: boolean;
  at: number;
  /** How many packets had arrived when it was sent: see `arrived`. */
  after: number;
  /** The realm has echoed it, so a later echo of the same text is another send's. */
  echoed: boolean;
  /** The decision it carries out, written on the row its echo is painted on (todo 119). */
  decision?: DecisionKind;
}

/** What the client drew in the realm's place, with the marks that decorate its lines. */
export interface Emitted {
  text: string;
  marks: Array<{ offset: number; mark: TerminalMark }>;
}

/** What the feed paints: the text, where each marked line starts, and where a row's time goes (`RowTimes`). */
export interface Painted {
  text: string;
  lines: Array<NonNullable<TimedChunk['lines']>[number]>;
  times: Array<NonNullable<TimedChunk['times']>[number]>;
  /** The text ends on a status line with nothing visible after it: `StreamChunk.prompt`. */
  prompt: boolean;
}

function blank(): Painted {
  return { text: '', lines: [], times: [], prompt: false };
}

/** Whether `text` ends on a finished status line, read from its last repaint on. */
function endsOnWholePrompt(text: string): boolean {
  const repaint = text.lastIndexOf(PROMPT_REPAINT);
  return isWholePrompt(
    stripAnsi(repaint === -1 ? text : text.slice(repaint + PROMPT_REPAINT.length))
  );
}

export class TerminalFeed {
  private queue: Sent[] = [];
  /** Popped by a prompt before the realm echoed them, for an echo that comes late: see `moveUpTo`. */
  private popped: Sent[] = [];
  /** How much of the tokenizer's pending tail has already been emitted. */
  private forwarded = 0;
  /** Whether the last thing emitted left the cursor at the start of a row. */
  private atLineStart = true;
  /** The tail as last seen, so a delayed forward emits what is still pending. */
  private tail = '';
  private hold: NodeJS.Timeout | null = null;
  /** How long the armed hold was given, so a longer wait can replace a shorter one. */
  private holdFor = 0;
  private out: Painted = blank();
  /** Which rows carry a time, decided as the text is appended (todo 27). */
  private readonly rows = new RowTimes();
  /** The tail already closed the window, so the framed status line must not close it twice. */
  private acknowledged = false;
  /** Something was withheld since the last emit, so the next shown line needs its own row. */
  private swallowed = false;
  /**
   * A drawn prompt took the realm's reset after it ({@link afterStyling}), so
   * the colour its design ends in stays on the console until something resets
   * it. That colour is for the typed line only: the reset is painted before
   * the first thing written once the prompt's row has ended (`settle`).
   */
  private owesReset = false;
  /** The listing being withheld for a rewrite, its lines so far, and the clock that gives up on it. */
  private held: { type: BlockType; lines: HeldLine[]; timer: NodeJS.Timeout | null } | null = null;
  /** A line or a listing drawn in the realm's place once the session has read it: see `drawUnread`. */
  private unread: UnreadLine | UnreadListing | null = null;
  /** Packets read so far, counted as each one starts: see `arrived`. */
  private received = 0;
  /** The packet the unframed tail began in, or null with no tail. */
  private tailSince: number | null = null;
  /** The packet a held line was framed in, while it is fed: see `heldSince`. */
  private since: number | null = null;

  constructor(
    private readonly source: FeedSource,
    /** Called with whatever a delayed hold releases, outside any chunk. */
    private readonly release: (painted: Painted) => void
  ) {}

  /**
   * A packet has arrived and its lines are about to be fed.
   *
   * Nothing in a packet can answer a command sent while it was being read: the
   * server wrote it first. An automated `rm` sent in reply to a refusal went
   * out between that line and the status line behind it in the same packet,
   * the status line closed the `rm`'s window, and the `rm`'s own answer came
   * next and was painted. A command is answered only by packets that arrive
   * after it (`answerable`).
   */
  arrived(): void {
    this.received += 1;
  }

  /** The packet being read now, for a line that is framed in it and fed later (`heldSince`). */
  get packet(): number {
    return this.received;
  }

  /**
   * Feeds a line framed in `packet` and held since (`LineFilters`): it answers
   * only a command sent before that packet, however many came while it waited.
   */
  heldSince(packet: number, feed: () => void): void {
    this.since = packet;
    try {
      feed();
    } finally {
      this.since = null;
    }
  }

  /** The packet the line being fed arrived in. */
  private get reading(): number {
    return this.since ?? this.received;
  }

  /**
   * A command went out. `user` commands are never quiet, and carry no
   * decision; one whose settings have no field is painted as undecided, since
   * its gear would open nothing.
   */
  sent(command: string, from: 'user' | 'automation', decision?: DecisionKind): void {
    const typed = command.trim();
    // A bare Enter has no first word to key on, and it is the client's own
    // room read — so it answers to `BARE_ENTER` rather than to nothing.
    const word = typed.length === 0 ? BARE_ENTER : (typed.split(SPACES)[0]?.toLowerCase() ?? '');
    const quiet = from === 'automation' && this.source.isQuiet(word);
    this.queue.push({
      command,
      quiet,
      at: this.source.now(),
      after: this.received,
      echoed: false,
      ...(decision === undefined || !hasSettingField(decision) ? {} : { decision })
    });
    this.expire();
  }

  /**
   * The realm echoed `echo`: the queue moves up to the command it repeats,
   * past any ahead of it that were answered without a status line or never
   * answered. False when nothing queued and answerable is that command.
   */
  private moveUpTo(echo: string): boolean {
    this.expire();
    const echoes = (sent: Sent): boolean =>
      this.reading > sent.after && sent.command.trim() === echo.trim();
    const index = this.queue.findIndex(echoes);
    if (index > 0) this.queue.splice(0, index);
    if (index >= 0) {
      this.queue[0]!.echoed = true;
      return true;
    }
    /*
     * Popped before it was echoed: a prompt the realm repainted between the
     * send and the answer (a broadcast, a login burst read in two pieces)
     * closed it early. The echo is the realm starting on it, so it is put
     * back at the head and its answer is withheld as it would have been.
     */
    const late = this.popped.findIndex((sent) => !sent.echoed && echoes(sent));
    if (late < 0) return false;
    const [sent] = this.popped.splice(late, 1);
    this.queue.unshift({ ...sent!, echoed: true });
    return true;
  }

  /** The head was acknowledged by a prompt, which is the command it answers. */
  private acknowledge(): Sent | undefined {
    const head = this.queue.shift();
    if (head !== undefined && head.quiet && !head.echoed) this.popped.push(head);
    return head;
  }

  /**
   * Whether a prompt that began arriving in packet `began` is the head's
   * acknowledgement: only if the head went out before it. A prompt painted
   * before the command went out is not its answer, whatever is glued on.
   */
  private answersHead(began: number): boolean {
    const head = this.queue[0];
    return head !== undefined && head.after < began;
  }

  /** Whether a quiet command's window is open: the next packet's lines answer it. */
  get quiet(): boolean {
    this.expire();
    return this.queue[0]?.quiet ?? false;
  }

  /** Whether the line being read now is the answer to a quiet command. */
  private get answeringQuiet(): boolean {
    return this.quiet && this.answerable();
  }

  /** Whether what is being read now could answer the head: it arrived after the head was sent. */
  private answerable(): boolean {
    const head = this.queue[0];
    return head !== undefined && this.reading > head.after;
  }

  /**
   * A framed line arrived. Decides what of it the terminal sees and appends
   * it to the current chunk's output.
   */
  line(
    text: string,
    terminator: LineTerminator,
    plain: string,
    type: BlockType | null,
    id?: LineId,
    facts?: LineFacts
  ): void {
    this.drawUnread();
    this.cancelHold();
    const already = this.forwarded;
    // The packet this line began in: an earlier one's when it was the tail.
    const began = this.tailSince ?? this.reading;
    this.forwarded = 0;
    this.tail = '';
    this.tailSince = null;

    /*
     * A listing the client draws itself. Its lines are withheld from the
     * header on and drawn at once when it completes — a table cannot be
     * drawn a row at a time, and xterm has no unprint — so the line that
     * completes it releases the drawing first and is then painted as itself,
     * which for a listing ended by the prompt is the designed prompt row.
     * A listing that ends without a block, or one the design declines, is
     * painted as it was sent, in order.
     */
    if (this.held !== null) {
      // A line the classifier faulted on has no facts; it is still inside
      // the listing, and painting it ahead of the drawing would reorder it.
      const done =
        facts !== undefined &&
        (facts.closed !== undefined ||
          facts.batchNow === null ||
          facts.batchNow !== this.held.type);
      if (!done) {
        this.held.lines.push({
          text,
          terminator,
          ...(id ? { id } : {}),
          volunteered: type !== null && VOLUNTEERED.has(type)
        });
        return;
      }
      const closed = facts?.closed?.type === this.held.type ? facts.closed : undefined;
      // A listing that ends on its own last line (`i`'s load line, a wrapped
      // exit list) keeps that line, and is drawn once the session has read
      // it, as a single line is: the room a wrapped `Obvious exits:` completes
      // is placed only then.
      if (closed !== undefined && type !== 'status-line') {
        this.held.lines.push({ text, terminator, ...(id ? { id } : {}), volunteered: false });
        this.unread = { kind: 'listing', block: closed, lines: this.held.lines };
        this.dropHeld();
        return;
      }
      this.releaseHeld(closed ? (this.source.rewrite?.(closed) ?? null) : null);
    }

    /*
     * The echo is the server saying which command it is on. A command in
     * the FIFO ahead of the one echoed was answered without a status line —
     * or never answered — and either way is not what the lines that follow
     * belong to, so the queue moves up to the echoed command. Without this a
     * command the server did not acknowledge sat at the head until it was
     * written off, and the quiet command behind it was shown in full.
     */
    const typedEcho = type === 'command-echo' && this.moveUpTo(plain);

    // The acknowledgement: pops the command it answers, and is always shown —
    // as the client's own line where one is designed and none of it has been
    // painted yet, which is the prompt arriving whole with its terminator.
    if (type === 'status-line') {
      /*
       * A prompt painted before the command went out takes the command's
       * echo on its own row, so the two frame as one line (`]: rm`). The
       * prompt acknowledges only a head sent before it began (`answersHead`),
       * and the echo moves the queue up to the command it repeats, leaving
       * that window open for its answer: two `rm` in flight are told apart.
       * The echo of a quiet command is withheld; the prompt is still shown.
       */
      const answered =
        !this.acknowledged && this.answersHead(began) ? this.acknowledge() : undefined;
      this.acknowledged = false;
      const echo = tailAfterPrompt(plain);
      const echoed = echo !== null && this.moveUpTo(echo);
      // The command whose echo is on this row: the one the echo moved up to,
      // or the one this prompt answered when the echo repeats it.
      const by = echoed
        ? this.queue[0]
        : echo?.trim() === answered?.command.trim()
          ? answered
          : undefined;
      // Where the prompt ends in `plain`, when the echo after it is withheld.
      const end = echoed && this.answeringQuiet ? plain.length - echo.length : null;
      const shown = end === null ? text : text.slice(0, afterStyling(text, rawIndexOf(text, end)));
      const drawn = already === 0 ? this.designed(shown, plain.slice(0, end ?? undefined)) : null;
      const rest = drawn ?? shown.slice(already);
      // The echo shown moves the row to the send; a prompt already painted
      // untimed (its head did not read as one yet) is timed now.
      const kind: RowText = echoed && end === null && rest.length > 0 ? 'status-echo' : 'status';
      const decision = end === null ? by?.decision : undefined;
      if (rest.length === 0) this.time(kind, decision);
      this.emit(rest, terminator, id, kind, decision);
      if (drawn !== null) this.owesReset = true;
      // The design ends where the player's template does; only its terminator says the row went on.
      if (drawn !== null) this.out.prompt = terminator !== 'newline';
      if (end !== null) this.swallowed = true;
      return;
    }
    this.acknowledged = false;

    const withhold =
      this.answeringQuiet && already === 0 && (type === null || !VOLUNTEERED.has(type));
    if (!withhold && already === 0 && facts !== undefined && this.source.rewrites !== undefined) {
      /*
       * The header of a listing the client will draw: withheld from here,
       * with the clock that gives up on a listing the server never ends.
       * Only while none of it has been painted — a header whose head went
       * out as a tail before it was framed is a listing painted as sent.
       */
      const opens =
        facts.batchWas === null && facts.batchNow !== null && this.source.rewrites(facts.batchNow);
      if (opens && facts.batchNow !== null) {
        this.held = {
          type: facts.batchNow,
          lines: [{ text, terminator, ...(id ? { id } : {}), volunteered: false }],
          timer: null
        };
        this.armHeldTimer();
        return;
      }
      // One line the client draws in the realm's place: the experience line,
      // the exits. Drawn once the session has read it (`drawUnread`).
      if (facts.batchNow === null && type !== null && this.source.rewrites(type)) {
        this.unread = { kind: 'line', block: facts.block, text, terminator, ...(id ? { id } : {}) };
        return;
      }
    }
    if (!withhold) {
      const kind: RowText = typedEcho ? 'echo' : 'other';
      this.paintAsSent(
        text.slice(already),
        terminator,
        already === 0 && plain.length > 0,
        id,
        kind,
        typedEcho ? this.queue[0]?.decision : undefined
      );
      return;
    }

    this.withhold(text, terminator, id);
  }

  /**
   * A framed line a filter took out (`LineFilters`): nothing has read it and
   * none of it is painted. One whose head already went out as a tail is
   * finished as sent, since xterm has no unprint.
   */
  filtered(text: string, terminator: LineTerminator): void {
    this.drawUnread();
    this.cancelHold();
    const already = this.forwarded;
    this.forwarded = 0;
    this.tail = '';
    this.tailSince = null;
    if (already > 0) this.paintAsSent(text.slice(already), terminator, false);
    else this.withhold(text, terminator);
  }

  /** A whole line kept off the console. */
  private withhold(text: string, terminator: LineTerminator, id?: LineId): void {
    this.swallowed = true;
    this.drop(id);
    // Withheld — but the repaint marker is the prompt row being erased, and
    // the terminal must still see that or the next status line paints over
    // the old one.
    if (terminator === 'repaint' && text.endsWith(PROMPT_REPAINT)) {
      this.append(PROMPT_REPAINT, 'other');
      this.atLineStart = true;
    }
  }

  /**
   * A line painted as the realm sent it. One landing after withheld lines
   * would otherwise be glued to the prompt the withheld echo's newline was
   * meant to end, so a whole line (`fresh`) starts a row of its own.
   */
  private paintAsSent(
    text: string,
    terminator: LineTerminator,
    fresh: boolean,
    id?: LineId,
    kind: RowText = 'other',
    decision?: DecisionKind
  ): void {
    if (this.swallowed && !this.atLineStart && fresh && terminator !== 'repaint') {
      this.append('\r\n', 'other');
      this.atLineStart = true;
    }
    this.emit(text, terminator, id, kind, decision);
  }

  /**
   * The line the client draws in the realm's place, drawn now that the
   * session has read it: its facts are what reading it settled, such as the
   * room an `Obvious exits:` line completes, which the tracker places only
   * after the feed has seen the line. Called before anything else is painted
   * (the next line, the tail, the take), all in the call that framed it, so
   * nothing is reordered. Painted as sent where the design declines.
   */
  private drawUnread(): void {
    const unread = this.unread;
    if (unread === null) return;
    this.unread = null;
    const drawn = this.source.rewrite?.(unread.block) ?? null;
    if (unread.kind === 'listing') {
      this.paintListing(unread.lines, drawn);
      return;
    }
    if (drawn === null) {
      this.paintAsSent(unread.text, unread.terminator, true, unread.id);
      return;
    }
    // The realm's line is replaced; the drawing's own marks carry their own ids.
    this.drop(unread.id);
    this.emitDrawn(drawn);
    // The repaint marker still erases the prompt row it ended.
    if (unread.terminator === 'repaint' && unread.text.endsWith(PROMPT_REPAINT)) {
      this.append(PROMPT_REPAINT, 'other');
    }
  }

  /**
   * The unterminated tail as it stands after a chunk. Forwarded now outside
   * a quiet window; held briefly inside one.
   */
  partial(pending: string): void {
    this.drawUnread();
    this.tail = pending;
    if (pending.length === 0) this.tailSince = null;
    else this.tailSince ??= this.received;
    if (pending.length <= this.forwarded) return;

    /*
     * The status line closes the window the moment it is recognisable,
     * rather than when the idle flush frames it 150ms later: the next
     * command's echo can arrive in that gap, and it must not be attributed
     * to the command already answered.
     */
    const plain = stripAnsi(pending);
    const status = this.source.isStatus(plain.trimStart());
    // A status line whose head went out before it read as one (split across reads).
    if (status && this.forwarded > 0) this.time('status');
    if (this.answeringQuiet && status && this.answersHead(this.tailSince ?? this.received)) {
      this.acknowledge();
      this.acknowledged = true;
    }

    // A listing being withheld holds its tail too: the prompt that ends it
    // is drawn after the listing, once the idle flush frames it as a line.
    if (this.held !== null) return;

    /*
     * A prompt that has opened and not closed is still being written. Only
     * while a design is on does that matter to the feed: painted raw, the
     * half-prompt cannot be taken back and the design is lost for that
     * prompt. The wait is the measured one (`promptHoldMs`, the bearfather
     * BBS's second write lands a tenth of a second after its first), not the
     * quiet window's forty milliseconds, which was written for a chunk cut by
     * the network rather than a prompt the server writes in two pieces.
     */
    const opening =
      this.forwarded === 0 &&
      this.source.designing?.() === true &&
      !status &&
      (PROMPT_OPENING.test(plain) || ONLY_STYLING.test(pending));

    // A status line is always shown, whatever it acknowledged and whatever
    // is queued behind it: it is the prompt row.
    if (!this.answeringQuiet || status) {
      this.cancelHold();
      /*
       * The head of a listing the client draws is not painted ahead of its
       * line: themajorbbs writes `You are carrying 55 platinum pieces,` and
       * the rest of `i` as two packets (Soul, 2026-11-27: 328 of 4,051 pack
       * listings, median 10ms apart, longest 1s), and a header painted as a
       * tail is a listing painted as sent. The feed keeps no clock for it:
       * the idle flush frames the tail (`sentenceHoldMs` at most) and `line`
       * opens the listing from it.
       */
      if (this.forwarded === 0 && !status && this.source.opensListing?.(plain) === true) return;
      /*
       * The client's own line in the prompt's place — only while nothing of
       * this tail has been painted, since xterm has no unprint. A tail that
       * has opened like a prompt without finishing one is held for it, so a
       * prompt split across two chunks is drawn once, designed, rather than
       * half raw and then not at all. Held past the delay, it is painted as
       * sent: a design is presentation, and presentation never delays the
       * prompt for long.
       */
      if (this.forwarded === 0 && this.source.designing?.() === true) {
        /*
         * A prompt whose colon has not arrived is still arriving: the tolerant
         * pattern accepts `]` without one, and a chunk cut between the two
         * would draw the line and then paint a stray `:` after it. Held for
         * the short while a network cut needs; drawn at the hold's end if
         * nothing more comes.
         */
        if (status && !PROMPT_UNCLOSED.test(plain)) {
          if (this.drawDesigned(pending, plain)) return;
        } else if (status) {
          this.armHold(PARTIAL_DELAY_MS);
          return;
        } else if (opening) {
          this.armHold(tuning().session.promptHoldMs);
          return;
        }
      }
      this.forwardTail(status ? 'status' : 'other');
      return;
    }
    // Inside a window the hold runs from the tail's first sight and is not
    // restarted — unless what has arrived since is a prompt still opening,
    // which needs the longer wait whatever the window gave it.
    const wanted = opening ? tuning().session.promptHoldMs : PARTIAL_DELAY_MS;
    if (this.hold && this.holdFor >= wanted) return;
    this.cancelHold();
    this.armHold(wanted);
  }

  /**
   * Paint the tail as it stands once `delay` has passed with nothing ending
   * it — designed, where it is a whole prompt the client draws and none of
   * it has been painted, else as sent.
   */
  private armHold(delay: number): void {
    this.holdFor = delay;
    this.hold = setTimeout(() => {
      this.hold = null;
      if (this.tail.length <= this.forwarded) return;
      // Still unterminated after the hold: paint it, because a prompt is a
      // line that ends by the server going quiet.
      const before = this.out;
      this.out = blank();
      const plain = stripAnsi(this.tail);
      const status = this.source.isStatus(plain.trimStart());
      const drawn =
        this.forwarded === 0 &&
        this.source.designing?.() === true &&
        status &&
        this.drawDesigned(this.tail, plain);
      if (!drawn) this.forwardTail(status ? 'status' : 'other');
      const released = this.out;
      this.out = before;
      if (released.text.length > 0) this.release(released);
    }, delay);
    this.hold.unref?.();
  }

  /** The whole tail, drawn as the client's line; false where the design declined. */
  private drawDesigned(pending: string, plain: string): boolean {
    const drawn = this.designed(pending, plain);
    if (drawn === null) return false;
    this.settle();
    this.append(drawn, 'status');
    this.out.prompt = true;
    this.forwarded = pending.length;
    this.atLineStart = false;
    this.owesReset = true;
    return true;
  }

  /** The prompt at the head of `text`, drawn by the client, or null to paint the realm's own. */
  private designed(text: string, plain: string): string | null {
    const design = this.source.design?.(plain);
    return design ? drawnOver(text, design) : null;
  }

  /** Everything emitted since the last take, for one push to the terminal. */
  take(): Painted {
    this.drawUnread();
    const taken = this.out;
    this.out = blank();
    return taken;
  }

  /** A new connection: nothing sent, nothing pending. */
  reset(): void {
    this.cancelHold();
    this.dropPending();
    this.dropHeld();
    this.queue = [];
    this.popped = [];
    this.forwarded = 0;
    this.atLineStart = true;
    this.tail = '';
    this.tailSince = null;
    this.out = blank();
    this.acknowledged = false;
    this.swallowed = false;
    this.unread = null;
    this.rows.reset();
  }

  dispose(): void {
    this.cancelHold();
    this.dropPending();
    this.dropHeld();
    this.unread = null;
  }

  /**
   * What was withheld for a listing, painted: the client's drawing where the
   * design produced one and the realm's lines otherwise, then any line the
   * server volunteered in the middle of it, which happened during the
   * listing and is never lost to the drawing.
   */
  private releaseHeld(drawn: Emitted | null): void {
    const held = this.held;
    if (held === null) return;
    this.dropHeld();
    this.paintListing(held.lines, drawn);
  }

  private paintListing(lines: readonly HeldLine[], drawn: Emitted | null): void {
    if (drawn === null) {
      for (const line of lines) this.emit(line.text, line.terminator, line.id);
      return;
    }
    this.emitDrawn(drawn);
    for (const line of lines) {
      if (line.volunteered) this.emit(line.text, line.terminator, line.id);
      else this.drop(line.id);
    }
  }

  /** The client's own lines, each marked line given its id where it lands in the chunk. */
  private emitDrawn(drawn: Emitted): void {
    if (drawn.text.length === 0) return;
    this.swallowed = false;
    this.settle();
    for (const { offset, mark } of drawn.marks) {
      const id = this.source.marks?.issue(mark);
      if (id !== undefined) this.out.lines.push({ offset: this.out.text.length + offset, id });
    }
    this.append(drawn.text, 'other');
    this.atLineStart = drawn.text.endsWith('\n');
  }

  /**
   * A listing the server never ended is painted as sent once `rewriteHoldMs`
   * has passed — outside any chunk, like a held tail — and the tail with it.
   */
  private armHeldTimer(): void {
    if (this.held === null) return;
    this.held.timer = setTimeout(() => {
      if (this.held === null) return;
      this.held.timer = null;
      const before = this.out;
      this.out = blank();
      this.releaseHeld(null);
      this.forwardTail('other');
      const released = this.out;
      this.out = before;
      if (released.text.length > 0) this.release(released);
    }, tuning().session.rewriteHoldMs);
    this.held.timer.unref?.();
  }

  /** A marked line that will never be painted: its id is let go. */
  private drop(id: LineId | undefined): void {
    if (id !== undefined) this.source.marks?.forget(id);
  }

  /** Every line not yet in a chunk, at a reset: withheld, waiting to be drawn, or not yet taken. */
  private dropPending(): void {
    for (const line of this.held?.lines ?? []) this.drop(line.id);
    const unread = this.unread;
    if (unread?.kind === 'listing') for (const line of unread.lines) this.drop(line.id);
    else this.drop(unread?.id);
    for (const line of this.out.lines) this.drop(line.id);
  }

  private dropHeld(): void {
    if (this.held?.timer) clearTimeout(this.held.timer);
    this.held = null;
  }

  /** The tail not yet painted; `status` where the tail is a status line, so a fresh row gets its time. */
  private forwardTail(kind: RowText): void {
    const fresh = this.tail.slice(this.forwarded);
    if (fresh.length === 0) return;
    this.settle();
    this.append(fresh, this.forwarded === 0 ? kind : 'other');
    // The head went out with an earlier read (omniversebbs.com writes `]: (Rest` and `ing) `), so the whole tail is judged.
    if (kind === 'status' && this.forwarded > 0) this.out.prompt = endsOnWholePrompt(this.tail);
    this.forwarded = this.tail.length;
    this.atLineStart = false;
  }

  private emit(
    text: string,
    terminator: LineTerminator,
    id?: LineId,
    kind: RowText = 'other',
    decision?: DecisionKind
  ): void {
    if (text.length === 0) {
      this.drop(id);
      return;
    }
    this.swallowed = false;
    this.settle();
    if (id) this.out.lines.push({ offset: this.out.text.length, id });
    this.append(text, kind, decision);
    this.atLineStart = terminator !== 'flush' || text.endsWith('\n');
  }

  /**
   * Pays the reset a drawn prompt owes, once its row has ended: the next row
   * starts in the default ink, whoever sent the line that ended it. Kept
   * across `reset()`, because the console keeps the colour across a dial.
   */
  private settle(): void {
    if (!this.owesReset || !this.atLineStart) return;
    this.append(SGR_RESET, 'other');
    this.owesReset = false;
  }

  /**
   * Appends painted text, with the row time `RowTimes` puts in front of it.
   * The echo of a command that carried out a decision names it in the row's
   * time, so the console's gear rides the time: a repaint, an overwrite and
   * the backscroll keep or drop both together (todo 119).
   */
  private append(text: string, kind: RowText, decision?: DecisionKind): void {
    const put = this.rows.before(text, kind, decision !== undefined);
    // A finished status line leaves the cursor at the input point; anything visible after moves it on.
    if (kind === 'status') this.out.prompt = endsOnWholePrompt(text);
    else if (stripAnsi(text).length > 0) this.out.prompt = false;
    if (put !== null) {
      this.out.times.push({
        offset: this.out.text.length,
        put,
        ...(put === 'time' && decision !== undefined ? { decision } : {})
      });
    }
    this.out.text += text;
  }

  /** A row time with no text behind it: the row the cursor is on, now. */
  private time(kind: RowText, decision?: DecisionKind): void {
    this.append('', kind, decision);
  }

  private expire(): void {
    const now = this.source.now();
    while (this.queue.length > 0 && now - this.queue[0]!.at > ABANDON_MS) this.queue.shift();
    this.popped = this.popped.filter((sent) => now - sent.at <= ABANDON_MS);
  }

  private cancelHold(): void {
    if (!this.hold) return;
    clearTimeout(this.hold);
    this.hold = null;
    this.holdFor = 0;
  }
}
