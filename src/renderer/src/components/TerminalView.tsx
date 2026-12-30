import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal, type ILink } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';

import GearSwapPopover from './GearSwapPopover';
import PopupMenu, { type MenuItem } from './PopupMenu';
import { clipboardIntent, readClipboard, writeClipboard } from '../lib/clipboard';
import { describeElement, ownsItsEnter } from '../lib/focus';
import { linkAt } from '../lib/linkify';
import { t } from '../lib/i18n';
import { measurePitch, whenFontArrives } from '../lib/fonts';
import type { TerminalConfig } from '@shared/config';
import type { GearSwap } from '@shared/gearSwaps';
import type { BackscrollPage } from '@shared/ipc';
import type { TerminalPalette } from '@shared/themes';
import type {
  EnterPlace,
  LostEnter,
  MarkChange,
  StreamChunk,
  TerminalActionName,
  AutoDropPress,
  TerminalSize
} from '@shared/types';
import type { RoomReference } from '@shared/world';
import { consoleWriter, type ConsoleWriter } from '../lib/console';
import { screenNotices, terminalSurface, type ScreenNotices } from '../lib/screenNotices';
import { typedLineDraw, typedLineSurface } from '../lib/typedLineDraw';
import type { NameIndex, SpanHit } from '../lib/names';
import type { Box } from '../lib/menu';
import { anchorRect, type PopoverAnchor } from '../lib/popover';
import { MARK_GLYPH } from './marks';
import { SGR_RESET } from '@shared/template';
import { sliceLines } from '../lib/chunks';
import { tuning } from '../lib/tuning';
import { silenceQueries } from '../lib/terminalQueries';
import { drawStamps, type ConsoleStamps } from '../lib/consoleStamps';
import { drawMarks, type ConsoleMarks } from '../lib/consoleMarks';
import { atLiveEdge, edgeOf, type ScrollEdge } from '../lib/pages';
import { linesOf, placeAt, rowOf, rowsOf, type Place } from '../lib/readBack';
import { whenIdle } from '../lib/idle';
import { remeasureCell } from '../lib/consoleCell';
import { consoleCursor, type ConsoleCursor } from '../lib/consoleCursor';

/** A page of backscroll as a console writes it: its text and the marks of its lines. */
export type MarkedText = Pick<BackscrollPage, 'text' | 'marks'>;

/** The handle the parent uses to drive the terminal once it has mounted. */
export interface TerminalHandle {
  write(chunk: StreamChunk): void;
  /** Draws what the console guessed the realm will echo, in order with its output (`lib/localEcho.ts`). */
  echo(text: string): void;
  /** The line kept until Enter as it is now, drawn on the last row with the cursor at `caret`; `entered` when the one before it was just sent (`lib/typedLineDraw.ts`). */
  typedLine(text: string, entered: boolean, caret: number): void;
  /** Lines already written, marked anew (`Push.marks`): drawn once what came before is parsed. */
  marks(changes: readonly MarkChange[]): void;
  /**
   * Write a restored backscroll a slice at a time, then `done` once parsed and
   * the view is at the live edge. See `lib/restore.ts`.
   */
  restore(page: MarkedText, done: () => void): void;
  /**
   * Replace everything held with a longer page of the same backscroll, now
   * holding `scrollback` lines, and keep the reader on the line they were on.
   */
  refill(page: MarkedText, scrollback: number, done: () => void): void;
  /** Whether lines have scrolled off the top, so older ones exist in main. */
  atCapacity(): boolean;
  /**
   * Empty the screen and the scrollback, for a slate about to show a different
   * character. Concatenating two characters' output into one backscroll is
   * worse than losing it: the reader cannot tell where one ends.
   */
  reset(): void;
  /** Print an engine message inline, in the game's own visual language. */
  notice(message: string): void;
  /** The cursor blinks green while on (`lib/consoleCursor.ts`). */
  offRound(on: boolean): void;
  jumpToLatest(): void;
  focus(): void;
  /** Find in the backscroll. Empty query clears the highlight. */
  search(query: string, direction: 'next' | 'previous'): void;
  /** The reader's place: the line at the top of the view (`lib/readBack.ts`). */
  place(): Place | null;
  /** Puts `place` at the top of the view; false when it is not held within reach. */
  showPlace(place: Place): boolean;
}

/** How the lost-Enter notice names each place other than a control. */
const ENTER_WHERE: Record<Exclude<EnterPlace, 'control'>, () => string> = {
  console: () => t('terminal.enterWhere.console'),
  elsewhere: () => t('terminal.enterWhere.elsewhere'),
  nowhere: () => t('terminal.enterWhere.nowhere')
};

export interface TerminalViewProps {
  /** Called with each keystroke or pasted run the user produces. */
  onInput(data: string): void;
  /** Called whenever the measured grid changes, for Telnet NAWS. */
  onResize(size: TerminalSize): void;
  /** A plain Enter this console never sent, for the capture (todo 00). */
  onLostEnter(report: LostEnter): void;
  /** Registers the handle the parent uses to push output in. */
  onReady(handle: TerminalHandle): void;
  /** Reports match counts as the query changes. */
  onSearchResult(result: { index: number; count: number } | undefined): void;
  /**
   * Every name the realm knows, for the console to recognise.
   *
   * Underlined on hover and clickable, through xterm's link provider — which
   * is asked about the row under the pointer and nothing else, so a realm of
   * three thousand names costs nothing until somebody points at one.
   */
  /** The console's name index — the realm's names and the people this character knows — or null before the realm's names arrive. */
  index?: NameIndex | null;
  /** A recognised name was clicked, and here is the cell box it occupies. */
  onInspect?(name: string, at: PopoverAnchor): void;
  /** A person's name clicked in the console: the Player flyout, beside the cells. */
  onSelectPlayer?(name: string, at: PopoverAnchor): void;
  /**
   * A gang's name clicked in the console: the Gang flyout, beside the cells.
   *
   * Its own handler rather than a kind the reference panel answers, for the
   * reason a person's is: what the client knows about a gang is who is in it,
   * and every one of those is itself an entity to click through to — which is
   * a panel, not a realm lookup.
   */
  onSelectGang?(name: string, at: PopoverAnchor): void;
  /**
   * A slot word in a listing's parenthesis clicked, `(Head)`: the slot's quick
   * view, paired with the mount for the reason a person's flyout is — it is a
   * table to read and click through, and the next line printed must not close it.
   */
  onSelectSlot?(slot: string, at: PopoverAnchor): void;
  /**
   * A room's name clicked in the console: the route panel, on that room.
   *
   * A separate handler rather than a kind the reference panel answers,
   * because the question somebody asks about a room they are not standing in
   * is *how do I get there* — the rule the map and the Route face already
   * follow. With the room the line was printed for when the character was
   * placed in it (`TerminalMark.room`), else null: a room name is routinely
   * shared by several rooms, and choosing one of them here would be the guess
   * this project refuses.
   */
  onChooseRoom?(name: string, room: RoomReference | null): void;
  /**
   * A console button main runs, rather than one that sends text.
   *
   * `Deposit All` names an action and carries no figure, because the figure is
   * not knowable until the `i` it sends has been answered — see
   * `TerminalIntentAction`. The renderer's job is to say which button was
   * pressed and nothing else.
   */
  onAct?(action: TerminalActionName): void;
  /** A rewrite's `{item.action.autoDrop}` pressed: the item, on or off the auto-drop list. */
  onAutoDrop?(press: AutoDropPress): void;
  /**
   * The rows under Copy and Paste: the recent rooms and loops (todo 28). Asked
   * when the menu opens. Never rejects: `useRecentMenu` reports a failed ask
   * in the console.
   */
  recent?(): Promise<MenuItem[]>;
  /** Live presentation options from the YAML file. */
  settings: TerminalConfig;
  /** Each line's time at the right edge (todo 25); nothing is drawn while off. */
  timestamps: boolean;
  /** Lines the console holds, a page of what main keeps (`lib/pages.ts`). */
  scrollback: number;
  /** The reader reached the oldest line held, the live edge, or left one. */
  onEdge?(edge: ScrollEdge): void;
  /** The resolved CSS font stack for `settings.font.family`. */
  fontStack: string;
  /** The active theme's 16-colour palette and ground. */
  palette: TerminalPalette;
  /**
   * Whether this terminal's measurements may be reported.
   *
   * False for a terminal that is mounted but not being shown. A hidden terminal
   * keeps its box so it can still be measured, but the measurement is not
   * *authoritative*: hiding one perturbs its own cell metrics — the renderer
   * changes underneath it — and publishing that sends a geometry the player
   * never saw. The server then re-wraps the scrollback of a character standing
   * still, which is rule 8 of docs/profiles.md §8.
   *
   * The last size reported while shown therefore stands until it is shown
   * again, at which point it reports whatever it really is now.
   */
  reportSize?: boolean;
  /**
   * A console the reader leaves rather than scrolls to its end (the copy of
   * the backscroll, todo 120): Jump to latest is always offered and calls this.
   */
  onLeave?(): void;
}

/**
 * The slate.
 *
 * Per docs/ui-design.md §1 nothing in here is translucent, rounded, animated or
 * tinted: the frame around it participates in the bento grid, but the ground
 * itself is opaque black and the character cell is never disturbed.
 */
export default function TerminalView({
  onInput,
  onResize,
  onLostEnter,
  onReady,
  onSearchResult,
  index,
  onInspect,
  onSelectPlayer,
  onSelectGang,
  onSelectSlot,
  onChooseRoom,
  onAct,
  onAutoDrop,
  recent,
  reportSize = true,
  settings,
  timestamps,
  scrollback,
  onEdge,
  onLeave,
  fontStack,
  palette
}: TerminalViewProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  /** Fits the grid to the element, keeping a following console at the live edge. */
  const fitRef = useRef<(() => void) | null>(null);
  const stampsRef = useRef<ConsoleStamps | null>(null);
  const marksRef = useRef<ConsoleMarks | null>(null);
  const [pinned, setPinned] = useState(true);
  /** The gear swap whose pieces were clicked, and where. */
  const [swap, setSwap] = useState<{ gear: GearSwap; anchor: PopoverAnchor } | null>(null);
  const dismissSwap = useCallback(() => setSwap(null), []);
  // Not left open over another character's console.
  useEffect(() => {
    if (!reportSize) setSwap(null);
  }, [reportSize]);

  /**
   * Where the right-click menu is, and what was selected when it opened.
   *
   * The selection is captured with the click rather than read again when Copy
   * runs: what the entry copies is then exactly what was highlighted when the
   * menu was asked for, and the greyed-out state and the action cannot
   * disagree about it.
   */
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    selection: string;
    /** The address the right-click landed on; see `linkUnderPointer`. */
    link: string | null;
    /** The recent rooms and loops, as they were when the menu was asked for. */
    recent: MenuItem[];
  } | null>(null);

  /**
   * True while a selection is holding the viewport still.
   *
   * A read through a ref rather than through state because the writer below
   * consults it inside xterm's own callback, where a stale render's copy would
   * scroll the reader's selection off the screen — which is the exact thing
   * this exists to prevent.
   */
  const holdRef = useRef(false);

  /**
   * Whether the reader was last on the live edge by their own doing. xterm
   * maps its scroll offset to a row by cell height, so a metric change under a
   * hidden console can read as a scroll. `pinned` read from the buffer alone
   * took it for the reader scrolling up, and Jump to latest showed on a console
   * switched to without a scroll. Suspected cause, not measured (2026-11-25).
   * Only a scroll while the console is visible, outside a fit's window, clears it.
   */
  const followingRef = useRef(true);

  /**
   * The one thing that writes to this console, once the terminal exists.
   *
   * A ref because the console has more than one author and they are in
   * different effects: the stream's chunks and the client's notices are
   * handed out through the handle below, and the font warning is raised by
   * the effect that measures the face. A second author calling `term.write`
   * directly would be a second queue, which is precisely what having one is
   * for.
   */
  const writerRef = useRef<ConsoleWriter | null>(null);

  /**
   * Options at mount time. The terminal is constructed exactly once — throwing
   * away the xterm instance on a font change would throw away the backscroll
   * with it — so the initial values are read through a ref and every later
   * change is applied by the effect below instead.
   */
  const initial = useRef({ settings, scrollback, fontStack, palette });

  /**
   * The parent re-renders on every state change, but the xterm instance must be
   * created exactly once. Callbacks are read through a ref so the effect below
   * never needs them in its dependency list.
   */
  const handlers = useRef({
    onInput,
    onResize,
    onLostEnter,
    onReady,
    onSearchResult,
    onInspect,
    onSelectPlayer,
    onSelectGang,
    onSelectSlot,
    onChooseRoom,
    onAct,
    onAutoDrop,
    onEdge
  });
  handlers.current = {
    onInput,
    onResize,
    onLostEnter,
    onReady,
    onSearchResult,
    onInspect,
    onSelectPlayer,
    onSelectGang,
    onSelectSlot,
    onChooseRoom,
    onAct,
    onAutoDrop,
    onEdge
  };

  /*
   * The name index, rebuilt only when the realm's names change — once per
   * session in practice — and read through a ref by the link provider, which
   * is registered once with the terminal.
   */
  /*
   * The name index, owned by `App` — one object per character, the realm's
   * names built once and the people set onto it in place — and read through
   * a ref by the link provider, which is registered once with the terminal.
   * Shared with the cards that quote the server's sentences, so the console
   * and a card cannot disagree about what is a name.
   */
  const namesRef = useRef<NameIndex | null>(null);
  useEffect(() => {
    namesRef.current = index ?? null;
  }, [index]);

  /** Read through a ref so the terminal's own listeners see the current value. */
  const reportRef = useRef(reportSize);
  /** Puts the console on its WebGL renderer, if it is not yet; null before mount. */
  const webglRef = useRef<(() => void) | null>(null);
  const cursorRef = useRef<ConsoleCursor | null>(null);

  /**
   * Read at search time rather than captured at mount, so the overview-ruler
   * marks a search paints follow a theme swap instead of keeping the colours
   * of whatever theme was active when the terminal was built.
   */
  const paletteRef = useRef(palette);
  paletteRef.current = palette;

  /*
   * Becoming visible republishes the geometry.
   *
   * While hidden this terminal has been holding whatever it last reported for
   * real, so anything that changed the window in the meantime has to be told
   * now — otherwise the character keeps formatting to a window size that no
   * longer exists.
   */
  useEffect(() => {
    const wasReporting = reportRef.current;
    reportRef.current = reportSize;
    const term = termRef.current;
    if (!reportSize || wasReporting || !term) return;
    webglRef.current?.();
    fitRef.current?.();
    handlers.current.onResize({ cols: term.cols, rows: term.rows });
  }, [reportSize]);

  /**
   * Jumping back to the live edge is a terminal action, so it ends with focus
   * in the terminal — clicking the button would otherwise leave focus on the
   * button and swallow the next thing the user types.
   *
   * It also drops any selection, because a selection is what stops the view
   * following the game (see `holdRef`), and a button that says "jump to
   * latest" must actually resume following rather than snap back once and
   * freeze again on the next line the server sends.
   */
  const jumpToLatest = useCallback(() => {
    const term = termRef.current;
    if (!term) return;
    holdRef.current = false;
    followingRef.current = true;
    term.clearSelection();
    term.scrollToBottom();
    term.focus();
    setPinned(true);
  }, []);

  /**
   * Copy what is selected — or what was, when a menu was opened over it — and
   * then let go of it.
   *
   * **Copying is the end of the gesture**, so it releases the hold and returns
   * to the live edge. It did not, at first: the selection stayed, which meant
   * the console stayed frozen where the reader had stopped it, and a player who
   * had just taken a copy of something went on playing into a view that had
   * quietly stopped following the game. Keeping it would only be worth
   * anything to somebody about to copy the *same run twice*, which is not what
   * anybody does; and the run is on the clipboard by then anyway.
   *
   * Nothing is lost by releasing: the backscroll is still there, and scrolling
   * up again is one wheel turn.
   */
  const copySelection = useCallback(
    (text?: string) => {
      void writeClipboard(text ?? termRef.current?.getSelection() ?? '');
      jumpToLatest();
    },
    [jumpToLatest]
  );

  /**
   * Paste through the terminal's own paste path, not straight at the socket.
   *
   * `Terminal.paste` normalises the line endings and brackets the run if the
   * server asked for bracketed paste, then raises it as ordinary input — so it
   * arrives at `onInput` down the identical path a keystroke takes, and
   * everything hung off that path (the tracker, the capture, the redaction of
   * an answer to a password prompt) sees it. A second route to the socket
   * would be a second copy of all of that, and copies drift.
   *
   * It scrolls to the live edge afterwards, which xterm does for itself on a
   * keystroke and cannot do here: intercepting the chord means its own
   * scroll-on-input never runs. Typing into a view you cannot see is how a
   * command goes somewhere unintended.
   */
  const pasteClipboard = useCallback(() => {
    void readClipboard().then((text) => {
      const term = termRef.current;
      if (!term || text.length === 0) return;
      term.paste(text);
      term.scrollToBottom();
    });
  }, []);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const term = new Terminal({
      allowProposedApi: true,
      convertEol: false,
      cursorBlink: initial.current.settings.cursorBlink,
      cursorStyle: initial.current.settings.cursorStyle,
      // The virtualised backscroll requirement: xterm keeps only the viewport in
      // the DOM and the rest in a circular buffer, so 100k lines costs memory
      // proportional to content, not to rendered nodes.
      scrollback: initial.current.scrollback,
      // The realm's `ESC[2J` (the logo on entry, train stats) pushes the screen
      // into the backscroll instead of erasing it: a relog kept nothing of the
      // screen before it (Ray, 2026-12-15).
      scrollOnEraseInDisplay: true,
      fontFamily: initial.current.fontStack,
      fontSize: initial.current.settings.font.size,
      lineHeight: 1,
      letterSpacing: 0,
      theme: initial.current.palette,
      // The game view draws the console over its map, see-through (todo 140): a
      // palette with a transparent background, which xterm draws only when allowed.
      allowTransparency: true
    });

    const fit = new FitAddon();
    // The terminal answers no query a server sends and turns on no reporting
    // mode: xterm's answer would be typed into the game (todo 832).
    silenceQueries(term);
    stampsRef.current = drawStamps(term);
    const cursor = consoleCursor(term, initial.current.palette);
    cursorRef.current = cursor;
    const marks = drawMarks(term, {
      glyph: (icon) => MARK_GLYPH[icon],
      send: (command) => handlers.current.onInput?.(`${command}\r`),
      act: (action) => handlers.current.onAct?.(action),
      autoDrop: (press) => handlers.current.onAutoDrop?.(press),
      // Paired with the mount, as a person's flyout is: the next line printed must not close it.
      gear: (gear, from) =>
        setSwap({ gear, anchor: { box: from.getBoundingClientRect(), within: mount } })
    });
    marks.showRooms(initial.current.settings.roomNumbers);
    marksRef.current = marks;
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    /*
     * A web address the realm printed becomes clickable.
     *
     * The one decoration the console is allowed. It adds no layout — xterm
     * draws the underline in the cell the character already occupies — so the
     * maps, frames and stat columns the game lays out in character cells are
     * untouched, which is the rule the terminal is otherwise exempt from
     * everything for.
     *
     * `window.open` rather than an IPC of its own: main's window-open handler
     * already refuses to open anything in the app frame, and it is where the
     * *scheme* is checked. What is being clicked is text somebody else typed
     * into a MUD, and handing an arbitrary string to the operating system is a
     * different act from opening a web page.
     *
     * The handler is explicit because the addon's default one does not work
     * here at all: it calls `window.open()` with **no URL** and then assigns
     * `location.href` to the window it gets back — and main's handler, seeing
     * `about:blank`, denies the open and hands back nothing, so the click
     * died in silence. Passing the URI through `window.open` directly is what
     * lets the main-side scheme check see the real address and hand it to the
     * operating system's browser.
     */
    term.loadAddon(new WebLinksAddon((_event, uri) => window.open(uri)));
    term.unicode.activeVersion = '11';

    /*
     * A name the realm knows becomes clickable, the same way a web address
     * does and with the same guarantee: xterm draws the underline in the cell
     * the character already occupies, so nothing the server laid out moves.
     * Asked about the row under the pointer only, and answered from an index
     * built once, so a hover costs a few lookups and no round trip. The
     * click opens the realm's answer beside the word: the cell box is handed
     * up, because a cell has no element for a panel to anchor to.
     *
     * The row is read with its neighbours, because a name can be folded
     * across two of them — by the server, which breaks some listings at a
     * word (the carried listing arrived as `silk` at the end of one row and
     * `trousers` at the start of the next), or by the pane, which wraps a
     * long line at the cell. `isWrapped` tells the two apart, and a row
     * followed by a pane wrap keeps its trailing spaces, because the space
     * at that fold is a real cell.
     *
     * A pane wrap is one link across two rows, the shape the web-links addon
     * uses for a wrapped address: the cells are contiguous, so the underline
     * is too. A server fold is not — xterm draws a two-row range over every
     * cell between its ends, and after a hard break that is the empty tail of
     * the first row, so `golden` was underlined out to the right edge before
     * `amulet` was. So a folded name is two links, each to its own word's
     * end, and hovering either lays an underline over the other through the
     * decoration layer, which is where the client already draws what the
     * grid cannot. Each half anchors the answer to itself.
     */
    const links = term.registerLinkProvider({
      provideLinks: (row, callback) => {
        const index = namesRef.current;
        const buffer = term.buffer.active;
        const line = buffer.getLine(row - 1);
        if (!index || !line) {
          callback(undefined);
          return;
        }
        const above = buffer.getLine(row - 2);
        const below = buffer.getLine(row);
        const text = line.translateToString(!below?.isWrapped);
        const rows = [
          { text: above?.translateToString(!line.isWrapped) ?? '', continues: false },
          { text, continues: line.isWrapped },
          { text: below?.translateToString(true) ?? '', continues: below?.isWrapped ?? false }
        ];
        // Row 1 of the three is the one asked about; a hit wholly on a
        // neighbour is that neighbour's to report when it is pointed at.
        const hits = index
          .findAcross(rows)
          .filter((hit) => hit.start.line <= 1 && hit.end.line >= 1);
        if (hits.length === 0) {
          callback(undefined);
          return;
        }

        /** A run of cells on one buffer row (zero-based; `to` exclusive). */
        interface Segment {
          bufferRow: number;
          from: number;
          to: number;
        }
        const pointer = (event: MouseEvent): Box => ({
          left: event.clientX,
          right: event.clientX,
          top: event.clientY,
          bottom: event.clientY
        });
        /*
         * What a click on a name opens: a person, the Player flyout — the
         * same question a click on a listing asks; anything the realm knows,
         * its answer. One gesture on every name the console recognises, which
         * is what makes the console a surface the rest of the client already
         * has, rather than a second vocabulary.
         */
        const open = (hit: SpanHit, at: PopoverAnchor, bufferRow: number): void => {
          switch (hit.kind) {
            case 'player':
              /*
               * Paired with the mount, not the screen. The realm's answer about
               * a word closes when the console scrolls, because the word moved;
               * a person's flyout carries the Access face, which writes to the
               * options file, and a gate that closes on the next line the game
               * prints is unusable in a busy room — the reason a popover was
               * once ruled out for it. The mount is the viewport's parent and
               * never scrolls, so the panel stays where the name was clicked,
               * like a right-click menu, until Escape or a click elsewhere.
               */
              handlers.current.onSelectPlayer?.(hit.text, { box: anchorRect(at), within: mount });
              return;
            case 'gang':
              /*
               * A gang, paired with the mount for the same reason a person is:
               * the panel is read and clicked through — a member's name opens
               * the flyout on *them* — and one that closed on the next line the
               * game printed would be unusable in a busy room.
               */
              handlers.current.onSelectGang?.(hit.text, { box: anchorRect(at), within: mount });
              return;
            case 'slot':
              handlers.current.onSelectSlot?.(hit.text, { box: anchorRect(at), within: mount });
              return;
            case 'room':
              /*
               * A room is the one kind whose answer is not a readout. The realm
               * knows where it is, and what a person wants from a place they are
               * not standing in is the way there — so this opens the route panel
               * the map and the Route face already open, rather than a card
               * restating a name they just read.
               */
              handlers.current.onChooseRoom?.(hit.text, marks.roomOn(bufferRow));
              return;
            case 'item':
            case 'mob':
            case 'spell':
            case 'race':
            case 'class':
              handlers.current.onInspect?.(hit.text, at);
              return;
            default: {
              const unhandled: never = hit.kind;
              throw new Error(`no panel opens for a ${String(unhandled)}`);
            }
          }
        };
        const link = (hit: SpanHit, own: Segment, other?: Segment): ILink => {
          let shadow: { dispose(): void } | undefined;
          const clear = (): void => {
            shadow?.dispose();
            shadow = undefined;
          };
          return {
            range: {
              start: { x: own.from + 1, y: own.bufferRow + 1 },
              end: { x: own.to, y: own.bufferRow + 1 }
            },
            text: hit.text,
            activate: (event) => {
              // The line's marker is on the row the name starts on, whichever half was clicked.
              const first = Math.min(own.bufferRow, other?.bufferRow ?? own.bufferRow);
              open(
                hit,
                cellAnchor(term, mount, own.from, own.to, own.bufferRow, pointer(event)),
                first
              );
            },
            hover: () => {
              clear();
              if (other) shadow = underline(term, other);
            },
            leave: clear,
            dispose: clear
          };
        };

        callback(
          hits.flatMap((hit) => {
            const startRow = row + hit.start.line - 2;
            const endRow = row + hit.end.line - 2;
            if (hit.start.line !== hit.end.line && !rows[hit.end.line]!.continues) {
              const head: Segment = {
                bufferRow: startRow,
                from: hit.start.col,
                to: rows[hit.start.line]!.text.length
              };
              const tail: Segment = { bufferRow: endRow, from: 0, to: hit.end.col };
              return [link(hit, head, tail), link(hit, tail, head)];
            }
            return [
              {
                range: {
                  start: { x: hit.start.col + 1, y: startRow + 1 },
                  end: { x: hit.end.col, y: endRow + 1 }
                },
                text: hit.text,
                activate: (event) => {
                  const from = hit.start.line === 1 ? hit.start.col : 0;
                  const to = hit.end.line === 1 ? hit.end.col : text.length;
                  open(hit, cellAnchor(term, mount, from, to, row - 1, pointer(event)), startRow);
                }
              }
            ];
          })
        );
      }
    });

    const search = new SearchAddon();
    term.loadAddon(search);
    search.onDidChangeResults((result) =>
      handlers.current.onSearchResult(
        result && result.resultCount > 0
          ? { index: result.resultIndex, count: result.resultCount }
          : undefined
      )
    );

    term.open(mount);

    // WebGL keeps frame times flat during combat bursts. It is unavailable in
    // some VMs and on stale drivers, and it can be lost at runtime, so both
    // failure paths fall back to the DOM renderer rather than breaking.
    /*
     * A box that grows under a following console shortens the viewport's
     * scroll range before xterm 5.5 redraws it. The browser clamps the
     * viewport's scroll offset, xterm reads that clamp as the reader scrolling
     * up a row or two and stops following, and nothing puts it back until
     * Jump to latest (Festus, 2026-11-01; measured in a harness: the
     * ResizeObserver fires at the live edge, and the clamp's scroll event
     * lands the next frame). So a scroll in the two frames after a fit is the
     * fit's, and a following console is put back on its last line. A wheel in
     * those frames is undone with it. A scroll the console makes on purpose
     * (a page refilled, the reader's place shown) ends the window. xterm 6
     * sets the scroll range without a scroll event, so this may no longer be
     * needed; not yet measured on 6 (2026-11-09).
     */
    /** The frame that ends the window after a fit, while one is open. */
    let fitFrame: number | null = null;
    const endFitWindow = (): void => {
      if (fitFrame !== null) cancelAnimationFrame(fitFrame);
      fitFrame = null;
    };
    /**
     * Fits the grid to the element. Skipped at zero size, the measurement that
     * fires while the window is minimised and would report a 1x1 grid over NAWS.
     */
    const refit = (): void => {
      if (mount.clientWidth <= 0 || mount.clientHeight <= 0) return;
      const buffer = term.buffer.active;
      const following =
        !holdRef.current && (followingRef.current || atLiveEdge(buffer.viewportY, buffer.baseY));
      fit.fit();
      if (!following) return;
      term.scrollToBottom();
      followingRef.current = true;
      endFitWindow();
      fitFrame = requestAnimationFrame(() => {
        fitFrame = requestAnimationFrame(() => {
          fitFrame = null;
        });
      });
    };
    fitRef.current = refit;
    let rendered = false;
    /** The live WebGL context, released by hand at unmount; null on the DOM renderer. */
    let context: WebGL2RenderingContext | null = null;
    const drawWithWebgl = (): void => {
      waiting();
      if (rendered) return;
      rendered = true;
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          context = null;
          webgl.dispose();
          /*
           * The DOM renderer's rows are shorter than WebGL's for the same
           * font, and nothing resizes the element, so without a refit the
           * grid keeps WebGL's row count and leaves a black band under the
           * last line, with Jump to latest up at the live edge.
           */
          refit();
          postNotice(t('terminal.webglLost'));
        });
        term.loadAddon(webgl);
        cursor.drawnBy(webgl);
        context =
          mount.querySelector<HTMLCanvasElement>('.xterm-screen canvas')?.getContext('webgl2') ??
          null;
      } catch {
        // DOM renderer remains active; nothing further to do.
      }
    };
    /*
     * The shown console takes it at once; one nobody is looking at waits for
     * the window to go idle (`hiddenWebglMs`), or for being shown. Every loaded
     * character mounts a console, and their WebGL set-up was about 430ms of the
     * window's first second and a half on the player's machine (2026-10-06).
     */
    let waiting = (): void => {};
    if (reportRef.current) drawWithWebgl();
    else waiting = whenIdle(drawWithWebgl, tuning().hiddenWebglMs);
    webglRef.current = drawWithWebgl;

    termRef.current = term;

    const publishSize = (): void => {
      if (!reportRef.current) return;
      handlers.current.onResize({ cols: term.cols, rows: term.rows });
    };
    /*
     * The columns this terminal holds now, on its own element, for the
     * console's width arithmetic (`lib/consoleWidth.ts`): React's copy of the
     * size is a fit behind while a drag or a split is under way, and a cell
     * measured against it was wrong by the columns in between (todo 09).
     */
    const markColumns = (): void => {
      if (term.element) {
        term.element.dataset['cols'] = String(term.cols);
        // The card desktop reads both for the console's floor (`consoleLeast`).
        term.element.dataset['rows'] = String(term.rows);
      }
    };

    fit.fit();
    markColumns();
    publishSize();

    /**
     * A selection holds the view still, exactly as backscrolling does.
     *
     * Highlighting something the server is still writing under is a race the
     * reader loses: the viewport follows the live edge, the highlighted run
     * scrolls off, and a drag that was half finished cannot be finished at
     * all. So a selection *is* a backscroll — the same pin, released the same
     * ways — rather than a second mechanism that has to be kept in step with
     * it. Nothing here re-implements scrolling: it stops the writer below
     * scrolling, which is what the pin already meant.
     */
    const selectionListener = term.onSelectionChange(() => {
      holdRef.current = term.hasSelection();
    });

    /*
     * The hold starts at the press, not when the selection is announced.
     *
     * xterm raises `onSelectionChange` on mouse-**up**: the model is updated
     * as the pointer moves, but nothing is fired until the gesture ends. A
     * drag with output arriving under it would therefore have scrolled the
     * very run being highlighted off the screen before anything knew a
     * selection was being made — which is the half of this that matters, since
     * a finished selection can always be made again and an interrupted one
     * cannot be finished at all.
     *
     * The press is watched here and the release on the document, because a
     * drag that started in the console does not have to end there.
     */
    let selecting = false;
    let followingAtPress = false;
    const startSelecting = (event: MouseEvent): void => {
      if (event.button !== 0) return;
      selecting = true;
      followingAtPress = atLiveEdge(term.buffer.active.viewportY, term.buffer.active.baseY);
      holdRef.current = true;
    };
    const stopSelecting = (): void => {
      if (!selecting) return;
      selecting = false;
      const selected = term.hasSelection();
      holdRef.current = selected;
      /*
       * A press that selected nothing is a click — and a click in the console
       * must never be a way to quietly stop it following the game. Output
       * arriving during those few milliseconds was held like any other, which
       * leaves the viewport a line or two behind the live edge with nothing on
       * screen to say why. Only what the press itself moved is put back: a
       * click made while genuinely backscrolled leaves the reader where they
       * were, which is where they asked to be.
       */
      if (!selected && followingAtPress) term.scrollToBottom();
    };
    mount.addEventListener('mousedown', startSelecting);
    document.addEventListener('mouseup', stopSelecting);

    /** Whether the shown console has sent a line end since the last plain Enter (todo 00). */
    let enterTaken = true;
    let enterTimer: ReturnType<typeof setTimeout> | null = null;
    term.onData((data) => {
      /*
       * Typing is playing, and playing outranks a selection left lying
       * around. Without this, a command sent with an hour-old highlight still
       * on screen would go out into a view frozen above the answer — during a
       * fight, which is when it matters, that is a client that has quietly
       * stopped showing the game.
       */
      if (holdRef.current) {
        holdRef.current = false;
        term.clearSelection();
      }
      if (/[\r\n]/.test(data)) enterTaken = true;
      handlers.current.onInput(data);
    });

    /*
     * A plain Enter the window saw that this console never sent (todo 00).
     * The capture shows the first Enter of a fast line never reaching main,
     * and nothing records keys or focus, so this says where it went. Matched
     * on the physical key, because an input method holding it reports
     * `Process` and 229. A text field or dialog that owns its Enter is left
     * alone; silence on a lost Enter means it never reached the page.
     */
    const watchEnter = (event: KeyboardEvent): void => {
      if (!reportRef.current) return;
      if (event.code !== 'Enter' && event.code !== 'NumpadEnter' && event.key !== 'Enter') return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target !== null && !mount.contains(target) && ownsItsEnter(target)) return;
      const place: EnterPlace =
        target === null || target === document.body
          ? 'nowhere'
          : mount.contains(target)
            ? 'console'
            : // Another character's cell; this console's own controls name themselves.
              target.closest('.terminal-cell')?.contains(mount) === false
              ? 'elsewhere'
              : 'control';
      const control = place === 'control' && target !== null ? describeElement(target) : null;
      const where = control ?? (place === 'control' ? '' : ENTER_WHERE[place]());
      const code = event.keyCode;
      enterTaken = false;
      if (enterTimer !== null) clearTimeout(enterTimer);
      enterTimer = setTimeout(() => {
        enterTimer = null;
        if (enterTaken) return;
        postNotice(t('terminal.enterNotTaken', { where, code }));
        // The notice is paint only; the capture is what lines it up with the wire.
        handlers.current.onLostEnter({ place, control, code });
      }, tuning().enterTakenMs);
    };
    window.addEventListener('keydown', watchEnter, { capture: true });
    term.onResize(markColumns);
    term.onResize(publishSize);

    /*
     * Copy and paste, from the keyboard.
     *
     * xterm calls this before doing anything with a key and takes `false` as
     * "leave it alone" — but it does not prevent the *browser* default, so a
     * chord handled here has to say so itself or Chromium's own paste command
     * fires as well and the run arrives twice.
     */
    term.attachCustomKeyEventHandler((event) => {
      const intent = clipboardIntent(event, term.hasSelection());
      if (intent === null) return true;
      /*
       * In a browser tab the browser pastes. Returning `false` here without
       * preventing the default leaves the chord to Chromium, whose own paste
       * command raises a `paste` event on xterm's textarea, and xterm's
       * handler feeds it down the same input path `Terminal.paste` does. No
       * permission is asked — reading the clipboard from script is the one
       * thing a tab may not do without one — and `Shift Insert` and `Cmd V`
       * come with it. The desktop keeps intercepting, for the reason
       * `Invoke.pasteText` records: there the chord is bound to nothing.
       */
      if (intent === 'paste' && window.mudengine.host === 'web') return false;
      event.preventDefault();
      if (intent === 'copy') copySelection();
      else pasteClipboard();
      return false;
    });

    /**
     * Auto-scroll pinning. `scrollToBottom` on every chunk would fight the user
     * the moment they scroll up to read backscroll, so writes only scroll while
     * the viewport is already at the bottom, and the pin re-establishes itself
     * as soon as they return to the live edge.
     */
    let edge: ScrollEdge | null = null;
    const syncPin = (): void => {
      const buffer = term.buffer.active;
      /*
       * Nobody scrolls a console they cannot see (`visibility: hidden`, and no
       * pointer events), so a scroll there is xterm re-measuring: a following
       * console is put back, as it is in a fit's window.
       */
      if (
        !holdRef.current &&
        (followingRef.current || fitFrame !== null) &&
        !atLiveEdge(buffer.viewportY, buffer.baseY) &&
        (fitFrame !== null || !mount.checkVisibility({ visibilityProperty: true }))
      ) {
        // Scrolling raises `onScroll`, which runs this again at the live edge.
        term.scrollToBottom();
        return;
      }
      const now = edgeOf(buffer.viewportY, buffer.baseY);
      followingRef.current = now === 'latest';
      setPinned(now === 'latest');
      if (now === edge) return;
      edge = now;
      handlers.current.onEdge?.(now);
    };

    // xterm 6 raises `onScroll` for the reader's wheel, drag and keys as well as for output.
    const scrollListener = term.onScroll(syncPin);

    /**
     * The one thing that writes to this console, for as long as it lives.
     *
     * The server's chunks, the client's notices, the font warning and the
     * reset between two characters all go through it in the order they were
     * asked for. Two of them have to *read* the screen first — where a marked
     * line lands, whether a notice already has a line of its own — and
     * `term.buffer` answers for what has been parsed rather than for what has
     * been queued. See `consoleWriter`: waiting for that answer is exactly the
     * window in which the next chunk off the socket used to overtake the line
     * still waiting to be written.
     */
    const writer = consoleWriter(term);
    writerRef.current = writer;
    const notices: ScreenNotices = screenNotices(() => terminalSurface(term));
    /** The line kept until Enter, on the last row: off before every write and back after it. */
    const typed = typedLineDraw(
      () => typedLineSurface(term),
      writer.settled,
      () => tuning().localEchoGiveUpMs
    );
    /** The screen emptied, with the notices and marked rows it held. */
    const wipe = (): void => {
      notices.forget();
      typed.forget();
      term.reset();
      marks.cleared();
    };
    /**
     * Every notice, at the writer's `settled` moment. `term.buffer` answers
     * for what has been **parsed**, not for what has been queued: three
     * notices raised in one turn would all read the cursor as it was before
     * any of them. Where the bytes go is `screenNotices`'s.
     */
    const postNotice = (message: string): void => {
      notices.expect();
      const typing = typed.lift();
      writer.settled(() => notices.notice(message));
      typed.moved();
      if (typing) typed.settle();
    };

    handlers.current.onReady({
      write: (chunk) => {
        const buffer = term.buffer.active;
        const wasPinned = atLiveEdge(buffer.viewportY, buffer.baseY);
        /*
         * The line the reader is on, captured before the write moves the
         * buffer underneath it. A viewport already at the live edge follows
         * the new output on its own, so holding it still means putting it
         * back — and putting it back where it *was* is what makes a selection
         * behave as a backscroll rather than as a second kind of stillness.
         *
         * Read as the chunk is handed over rather than at the moment it is
         * written, and that is deliberate: both figures are the reader's own
         * viewport against the buffer's edge, and anything still queued ahead
         * of this chunk has moved neither of them. Waiting to read them would
         * cost the flush the plain case exists to avoid.
         */
        const held = holdRef.current ? buffer.viewportY : null;
        const settle = (): void => {
          if (held !== null) {
            if (term.buffer.active.viewportY !== held) term.scrollToLine(held);
            return;
          }
          if (wasPinned) term.scrollToBottom();
        };
        // Notices on a screen the server is drawing come off before its bytes
        // and go back after them, under whatever it drew.
        const typing = typed.lift();
        const bracketed = notices.active;
        if (bracketed) writer.settled(notices.lift);
        /*
         * A marked line's id registers its marker as it is parsed
         * (`consoleMarks`), and its mark is drawn once the chunk is: a
         * decoration over the cells, outside the grid, so nothing the server
         * laid out moves and no escape sequence that counts columns sees it.
         */
        writer.write(chunk.text, settle);
        const marked = chunk.marks;
        if (marked !== undefined) writer.settled(() => marks.apply(marked));
        if (bracketed) writer.settled(notices.settle);
        typed.printed(chunk.text, chunk.prompt === true);
        if (typing) typed.settle();
      },
      /*
       * The slate between two characters, in the queue rather than around it:
       * a reset that jumped the line would clear the screen and then have the
       * previous character's last chunk painted onto it.
       */
      marks: (changes) => writer.settled(() => marks.push(changes)),
      echo: (text) => writer.write(text),
      typedLine: typed.show,
      restore: (page, done) => {
        const typing = typed.lift();
        for (const piece of sliceLines(page.text, tuning().restoreSliceChars)) writer.write(piece);
        writer.settled(() => {
          marks.page(page.marks);
          // A reader who scrolled up or selected while it filled stays put.
          if (!holdRef.current) term.scrollToBottom();
          done();
        });
        typed.moved();
        if (typing) typed.settle();
      },
      refill: (page, lines, done) => {
        const typing = typed.lift();
        // Lines above the live viewport, read when the refill reaches the
        // front of the queue, so what arrived before it is counted.
        let above = 0;
        writer.settled(() => {
          const buffer = term.buffer.active;
          above = buffer.baseY - buffer.viewportY;
          term.options.scrollback = lines;
          wipe();
        });
        for (const piece of sliceLines(page.text, tuning().restoreSliceChars)) writer.write(piece);
        writer.settled(() => {
          marks.page(page.marks);
          done();
          // Said again once it is done: the edges it passed while filling were not heard.
          edge = null;
          endFitWindow();
          // A placement the reader asked for: the view is read where it lands.
          followingRef.current = false;
          term.scrollToLine(Math.max(0, term.buffer.active.baseY - above));
          syncPin();
        });
        typed.moved();
        if (typing) typed.settle();
      },
      atCapacity: () => term.buffer.active.baseY >= (term.options.scrollback ?? 0),
      reset: () => writer.settled(wipe),
      notice: postNotice,
      offRound: cursor.offRound,
      jumpToLatest,
      place: () => {
        const buffer = term.buffer.active;
        return placeAt(linesOf(rowsOf(buffer)), buffer.viewportY);
      },
      showPlace: (place) => {
        const buffer = term.buffer.active;
        const row = rowOf(linesOf(rowsOf(buffer)), place, tuning().readBackReach);
        if (row === null) return false;
        endFitWindow();
        followingRef.current = false;
        term.scrollToLine(row);
        // Said afresh: the edges a fill passed were not heard by the reader.
        edge = null;
        syncPin();
        return true;
      },
      focus: () => term.focus(),
      search: (query, direction) => {
        if (query.length === 0) {
          search.clearDecorations();
          handlers.current.onSearchResult(undefined);
          return;
        }
        /*
         * The theme's own inks, not literal colours: brightYellow marks every
         * match and brightWhite — the strongest ink in dark and light palettes
         * alike — marks the active one, so the ruler stays legible on a light
         * theme's paper instead of painting white on white.
         */
        const options = {
          decorations: {
            matchOverviewRuler: paletteRef.current.brightYellow,
            activeMatchColorOverviewRuler: paletteRef.current.brightWhite
          }
        };
        if (direction === 'next') search.findNext(query, options);
        else search.findPrevious(query, options);
      }
    });

    /*
     * The drawn grid is watched as well as the box. xterm measures its cell
     * again after every resize, so a fit made on a cell that has since changed
     * (a face that loaded late, a display at another scale) counts its rows on
     * the old one, and the box does not move again to correct it: rows of
     * black stayed under the last line until Find opened (the user,
     * 2026-12-04; `mudengine-ui` › *The grid is refitted when its cell moves*).
     */
    const observer = new ResizeObserver(refit);
    observer.observe(mount);
    const screen = mount.querySelector('.xterm-screen');
    if (screen) observer.observe(screen);

    return () => {
      waiting();
      endFitWindow();
      webglRef.current = null;
      window.removeEventListener('keydown', watchEnter, { capture: true });
      if (enterTimer !== null) clearTimeout(enterTimer);
      links.dispose();
      observer.disconnect();
      scrollListener.dispose();
      typed.dispose();
      selectionListener.dispose();
      mount.removeEventListener('mousedown', startSelecting);
      document.removeEventListener('mouseup', stopSelecting);
      /*
       * The addon's dispose leaves its context to the garbage collector, and
       * Chromium holds sixteen at once: every read-back copy opened adds one,
       * and the seventeenth takes the oldest, a live console's. After the
       * dispose, so the addon's own loss handler is gone and does not fire.
       */
      cursor.dispose();
      term.dispose();
      context?.getExtension('WEBGL_lose_context')?.loseContext();
      termRef.current = null;
      stampsRef.current = null;
      cursorRef.current = null;
      marksRef.current = null;
      fitRef.current = null;
      // The writer holds the disposed terminal; the font measurement resolves
      // on its own schedule and must not write into it.
      writerRef.current = null;
    };
  }, []);

  /**
   * Applies option changes from a config reload without rebuilding the
   * terminal. Font and size change the cell metrics, so the grid has to be
   * re-measured afterwards — otherwise the server keeps being told the old
   * geometry over NAWS and formats to a width that no longer exists.
   */
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;

    const metricsChanged =
      term.options.fontFamily !== fontStack || term.options.fontSize !== settings.font.size;

    term.options.fontFamily = fontStack;
    term.options.fontSize = settings.font.size;
    term.options.scrollback = scrollback;
    term.options.cursorBlink = settings.cursorBlink;
    term.options.cursorStyle = settings.cursorStyle;

    if (metricsChanged) fitRef.current?.();
  }, [fontStack, settings, scrollback]);

  /*
   * A cell measured before the console's face has loaded is the fallback's,
   * and xterm keeps it until the next resize. Measured again once the face
   * arrives; the grid's observer refits to the new cell.
   */
  useEffect(
    () =>
      whenFontArrives(fontStack, settings.font.size, () => {
        const term = termRef.current;
        if (term) remeasureCell(term);
      }),
    [fontStack, settings.font.size]
  );

  useEffect(() => stampsRef.current?.show(timestamps), [timestamps]);
  useEffect(() => marksRef.current?.showRooms(settings.roomNumbers), [settings.roomNumbers]);

  /**
   * Repaints the grid when the theme changes.
   *
   * Separate from the effect above because a palette swap costs a full
   * re-render of every cell and must not be triggered by an unrelated font or
   * scrollback edit. Colours do not touch cell metrics, so no refit follows.
   */
  useEffect(() => {
    cursorRef.current?.paint(palette);
  }, [palette]);

  /**
   * Verifies that what the browser actually resolved is fixed-pitch.
   *
   * The config layer guarantees the *stack* ends in `monospace`, but a user's
   * first choice can still resolve to a proportional face that happens to be
   * installed, and a font can be monospace for Latin while falling back to a
   * differently-sized face for CP437 block glyphs. Either shears every map and
   * frame the game draws, so it is reported in the stream rather than left for
   * the user to discover by eye.
   */
  useEffect(() => {
    // `document.fonts.ready` matters on the first paint: measuring before the
    // bundled faces have loaded reports the fallback's metrics, not theirs.
    let live = true;
    void document.fonts.ready.then(() => {
      if (!live) return;
      const writer = writerRef.current;
      if (!writer) return;
      const pitch = measurePitch(fontStack, settings.font.size);
      if (pitch.monospace) return;
      const warning = t('terminal.fontNotFixedPitch', {
        fontName: fontStack.split(',')[0]?.trim() ?? fontStack,
        widest: pitch.widest,
        narrowest: pitch.narrowest
      });
      // Through the writer like everything else: the faces resolve while the
      // opening banner is arriving, and a warning written past the queue
      // would land in the middle of a line the server was halfway through.
      writer.write(`\r\n\x1b[1;30;43m ${warning} ${SGR_RESET}\r\n`);
    });

    return () => {
      live = false;
    };
  }, [fontStack, settings.font.size]);

  /*
   * Which right-click the menu still waits on: a newer right-click, a press
   * anywhere in the console, or unmounting moves it on, so rows that arrive
   * after the player gave up never open a menu (todo 28).
   */
  const menuAsk = useRef(0);
  useEffect(
    () => () => {
      menuAsk.current += 1;
    },
    []
  );

  /** Leaving the menu is a terminal action, so the keyboard goes back there. */
  const dismissMenu = useCallback(() => {
    setMenu(null);
    termRef.current?.focus();
  }, []);

  return (
    <div
      className="terminal-cell"
      /*
       * The right-click menu.
       *
       * On the cell rather than on the mount so a click in the padding around
       * the grid still opens it, and `preventDefault` because the browser's
       * own menu here offers nothing that applies to a terminal — and a
       * built-in menu appearing over the game is the one surface in this app
       * whose look nobody controls.
       */
      onContextMenu={(event) => {
        event.preventDefault();
        const term = termRef.current;
        const mount = mountRef.current;
        const opened = {
          x: event.clientX,
          y: event.clientY,
          selection: term?.getSelection() ?? '',
          link: term && mount ? linkUnderPointer(term, mount, event) : null
        };
        // Opened once the recent rows are in, so it is measured and clamped
        // with them (`Popup` measures once per anchor).
        if (recent === undefined) {
          setMenu({ ...opened, recent: [] });
          return;
        }
        const ask = (menuAsk.current += 1);
        void recent().then((rows) => {
          if (menuAsk.current === ask) setMenu({ ...opened, recent: rows });
        });
      }}
      onPointerDown={(event) => {
        // A right press precedes its own `contextmenu`, so only another button cancels.
        if (event.button !== 2) menuAsk.current += 1;
      }}
    >
      <div className="terminal-mount" ref={mountRef} />
      {(!pinned || onLeave !== undefined) && (
        <button className="jump-latest" onClick={onLeave ?? jumpToLatest} type="button">
          {t('terminal.jumpToLatest')}
        </button>
      )}
      {swap !== null && (
        <GearSwapPopover
          anchor={swap.anchor}
          gear={swap.gear}
          onDismiss={dismissSwap}
          onInspect={onInspect}
        />
      )}
      {menu !== null && (
        <PopupMenu
          at={menu}
          items={[
            /*
             * First, and only when the click landed on one: a right-click on
             * an address has one obvious answer, and Copy below it would copy
             * the selection somewhere else on screen instead.
             */
            ...(menu.link === null
              ? []
              : [
                  {
                    label: t('terminal.contextMenu.copyLink'),
                    icon: 'link' as const,
                    run: () => {
                      dismissMenu();
                      void writeClipboard(menu.link ?? '');
                    }
                  }
                ]),
            {
              label: t('terminal.contextMenu.copy'),
              icon: 'copy',
              disabled: menu.selection.length === 0,
              run: () => {
                dismissMenu();
                copySelection(menu.selection);
              }
            },
            {
              label: t('terminal.contextMenu.paste'),
              icon: 'paste',
              run: () => {
                dismissMenu();
                pasteClipboard();
              }
            },
            ...menu.recent.map((item) => ({
              ...item,
              run: () => {
                dismissMenu();
                item.run();
              }
            }))
          ]}
          onDismiss={dismissMenu}
        />
      )}
    </div>
  );
}

/**
 * An underline laid over a run of cells that xterm is not underlining itself:
 * the other half of a name the server folded, while the pointer is on this
 * half. The decoration layer, like a mark's glyph, so nothing in the grid
 * moves. The marker is stated from the cursor, which is how xterm addresses
 * a buffer line; both are released together, and the line scrolling out of
 * the buffer releases them anyway.
 */
function underline(
  term: Terminal,
  cells: { bufferRow: number; from: number; to: number }
): { dispose(): void } | undefined {
  const buffer = term.buffer.active;
  const marker = term.registerMarker(cells.bufferRow - (buffer.baseY + buffer.cursorY));
  const decoration = term.registerDecoration({
    marker,
    x: cells.from,
    width: Math.max(1, cells.to - cells.from)
  });
  if (!decoration) {
    marker.dispose();
    return undefined;
  }
  // Added, never assigned: xterm's own class carries the positioning.
  decoration.onRender((element) => element.classList.add('terminal-link-shadow'));
  return {
    dispose: () => {
      decoration.dispose();
      marker.dispose();
    }
  };
}

/**
 * The web address under a right-click, or null where the pointer is not on one.
 *
 * `cellAnchor`'s inverse, and measured the same way: `.xterm-screen`'s box over
 * the terminal's own column and row counts, never a pixel constant. The console
 * draws into a grid, so there is no anchor element to ask — the answer comes
 * from the line's own text through `linkAt`, which is the same rule the Talk
 * card's links are cut by.
 *
 * **The logical line, not the row.** An address long enough to reach the right
 * edge is one link across two rows in xterm's buffer, so the rows are joined
 * back into the line the server sent (`isWrapped` walks both ways) and the
 * clicked column is offset into the join. Trailing spaces are kept
 * (`translateToString(false)`) because they are what makes a column an index.
 */
function linkUnderPointer(
  term: Terminal,
  mount: HTMLElement,
  event: React.MouseEvent
): string | null {
  const screen = mount.querySelector<HTMLElement>('.xterm-screen');
  if (!screen || term.cols === 0 || term.rows === 0) return null;
  const rect = screen.getBoundingClientRect();
  const column = Math.floor(((event.clientX - rect.left) / rect.width) * term.cols);
  const row = Math.floor(((event.clientY - rect.top) / rect.height) * term.rows);
  if (column < 0 || column >= term.cols || row < 0 || row >= term.rows) return null;

  const buffer = term.buffer.active;
  const clicked = buffer.viewportY + row;
  let first = clicked;
  while (buffer.getLine(first)?.isWrapped) first -= 1;
  let text = '';
  let offset = 0;
  for (let at = first; ; at += 1) {
    const line = buffer.getLine(at);
    if (line === undefined || (at > first && !line.isWrapped)) break;
    if (at === clicked) offset = text.length;
    text += line.translateToString(false);
  }
  return linkAt(text, offset + column);
}

/**
 * The screen box of a run of cells, for a panel to open beside, paired with
 * the element it was measured in.
 *
 * From the terminal's own geometry — the cell size is the mount's width over
 * its columns, measured, never a constant — and only for a row that is on
 * screen; a click can only land on one that is. Off-screen, and before the
 * terminal has been laid out, the caller's fallback stands in: the pointer's
 * own position, which is where the click was whatever the buffer says.
 *
 * `.xterm-screen` is what travels with the box, not `mount`. xterm 6 scrolls
 * the console by redrawing it and fires no DOM scroll, so a panel anchored
 * here stays until Escape, a click elsewhere or a resize.
 */
function cellAnchor(
  term: Terminal,
  mount: HTMLElement,
  start: number,
  end: number,
  bufferRow: number,
  fallback: Box
): PopoverAnchor {
  const screen = mount.querySelector<HTMLElement>('.xterm-screen');
  const within = screen ?? mount;
  if (!screen || term.cols === 0 || term.rows === 0) return { box: fallback, within };
  const rect = screen.getBoundingClientRect();
  const cellW = rect.width / term.cols;
  const cellH = rect.height / term.rows;
  const viewportRow = bufferRow - term.buffer.active.viewportY;
  if (viewportRow < 0 || viewportRow >= term.rows) return { box: fallback, within };
  return {
    box: {
      left: rect.left + start * cellW,
      right: rect.left + end * cellW,
      top: rect.top + viewportRow * cellH,
      bottom: rect.top + (viewportRow + 1) * cellH
    },
    within
  };
}
