/**
 * Types shared across the main, preload and renderer processes.
 * This module must stay dependency-free so it can be imported from any context.
 */
import type { GearSwap } from './gearSwaps';
import type { RoomReference } from './world';

/** How the engine describes a remote endpoint. */
export interface ConnectionTarget {
  /** Hostname or IP of the BBS / MUD server. */
  host: string;
  /** TCP port. MajorMUD hosts commonly use 23, 2323 or 4000. */
  port: number;
  /**
   * Character encoding of the byte stream once Telnet framing is removed.
   * `cp437` is correct for classic BBS art; `utf8` for modern derivatives.
   */
  encoding: StreamEncoding;
  /**
   * The port its SSH server is on, where the realm is reached by SSH; absent
   * is Telnet at `port`. `port` stays what names the realm (`realmAddress`),
   * so a realm moved to SSH keeps its players, speeds and records.
   */
  sshPort?: number;
}

/** Every encoding a stream can be read in; the union is derived from it, so the two cannot drift. */
export const ENCODINGS = ['cp437', 'utf8', 'latin1'] as const;

export type StreamEncoding = (typeof ENCODINGS)[number];

/**
 * Whether two targets are the same realm: the same host and port.
 *
 * The encoding is deliberately not compared. It says how this client reads
 * the bytes, not where they come from, and a loop or a journey carried across
 * a reconnect is a list of rooms *in a realm* — which is what the address
 * names. Hosts are compared case-insensitively because DNS is.
 */
export function sameTarget(a: ConnectionTarget, b: ConnectionTarget): boolean {
  return a.host.toLowerCase() === b.host.toLowerCase() && a.port === b.port;
}

/**
 * Which game a connection plays: the address dialled, and the realm its BBS
 * menu chose where it has one (todo 34).
 *
 * Paradigm lists `Paradigm PVE` and `Paradigm PVP` behind one address, so the
 * address alone mixes two games' players, speeds and records. `chosen` is the
 * name the menu printed for the entry picked (`RealmMenu`), not the number
 * sent, so a renumbered menu keeps its data. Null where there is no menu
 * (orohost), or before the menu has been answered and nothing is known.
 */
export interface Realm {
  readonly host: string;
  readonly port: number;
  readonly chosen: string | null;
}

/** The realm at `target`, with the menu's choice where one was read. */
export function realmOf(
  target: Pick<ConnectionTarget, 'host' | 'port'>,
  chosen: string | null = null
): Realm {
  return { host: target.host, port: target.port, chosen };
}

/**
 * The address alone, `orohost:2427`: lower-cased because hostnames are, and
 * trimmed because the profile's is what somebody typed.
 */
export function realmAddress(target: Pick<ConnectionTarget, 'host' | 'port'>): string {
  return `${target.host.trim().toLowerCase()}:${target.port}`;
}

/** What a store keys a realm on: the address, then the chosen realm's name (`host:port/Paradigm PVP`). */
export function realmName(realm: Realm): string {
  const address = realmAddress(realm);
  return realm.chosen === null ? address : `${address}/${realm.chosen}`;
}

/** A name `realmName` wrote, read back as a realm at `target`; null when it is another address's. */
export function realmNamedAt(
  name: string,
  target: Pick<ConnectionTarget, 'host' | 'port'>
): Realm | null {
  const address = realmAddress(target);
  if (name === address) return realmOf(target);
  if (!name.startsWith(`${address}/`)) return null;
  const chosen = name.slice(address.length + 1);
  return chosen.length > 0 ? realmOf(target, chosen) : null;
}

/**
 * Narrows a payload that crossed the bridge into a `ConnectionTarget`, or
 * rejects it.
 *
 * Parse, do not validate: the caller gets the typed value or `null` and cannot
 * carry on with something merely checked.
 *
 * The other payload a window sends that reaches the network. A port is the part
 * worth being strict about — it is handed to the socket layer, where anything
 * outside 1-65535 is a throw rather than a refusal, and a throw in an IPC
 * handler is a rejected promise nobody is holding.
 */
export function asConnectionTarget(value: unknown): ConnectionTarget | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Partial<ConnectionTarget>;

  if (typeof candidate.host !== 'string' || candidate.host.trim().length === 0) return null;
  if (!isPort(candidate.port)) return null;
  if (candidate.sshPort !== undefined && !isPort(candidate.sshPort)) return null;
  if (!ENCODINGS.includes(candidate.encoding as StreamEncoding)) return null;

  return {
    host: candidate.host.trim(),
    port: candidate.port,
    encoding: candidate.encoding as StreamEncoding,
    ...(candidate.sshPort === undefined ? {} : { sshPort: candidate.sshPort })
  };
}

/** The address a target is dialled at, as a player reads it: by SSH, its SSH server's port. */
export function dialledAddress({ host, port, sshPort }: ConnectionTarget): string {
  return `${host}:${sshPort ?? port}`;
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

export type ConnectionPhase = 'idle' | 'connecting' | 'connected' | 'closing' | 'closed' | 'error';
export const CONNECTION_PHASES: readonly ConnectionPhase[] = [
  'idle',
  'connecting',
  'connected',
  'closing',
  'closed',
  'error'
];

/**
 * Whether a Connect waits for this phase to end. Only a close does: a dial
 * still waiting on the socket is given up and made again (todo 22), and an
 * open socket is `connected`, where Connect hangs up.
 */
export function dialWaits(phase: ConnectionPhase): boolean {
  return phase === 'closing';
}

/** Whether no socket is open or opening, so a dial hangs nobody up. */
export function connectionDown(phase: ConnectionPhase): boolean {
  return phase === 'idle' || phase === 'closed' || phase === 'error';
}

export interface ConnectionState {
  phase: ConnectionPhase;
  target: ConnectionTarget | null;
  /** Epoch ms at which the socket became writable, or null. */
  connectedAt: number | null;
  /** Human-readable reason for the last transition to `closed` or `error`. */
  detail: string | null;
  /** The last dial was refused in a way another cannot mend (`SshRefused`), so none follows it. */
  refused?: boolean;
  /**
   * Who ended the last connection. Null while one has not ended.
   *
   * Three answers because the window has to tell them apart and `detail` is a
   * sentence: comparing a translated string to decide whether a character was
   * dropped is the guess this codebase refuses everywhere else. `player` is
   * Disconnect, a dial at another realm, typing your way out to the BBS menu
   * and quitting; `client` is the low-health hang-up acting for somebody who
   * is not there; `realm` is the far end going without anybody here asking,
   * which is the one that leaves a character standing in a lair.
   */
  endedBy: ConnectionEnd | null;
  /** Telnet options the engine and peer have agreed on, for diagnostics. */
  negotiated: NegotiatedOptions;
}

/** A character that has never been dialled. The window draws it until told otherwise. */
export const IDLE_CONNECTION: ConnectionState = {
  phase: 'idle',
  target: null,
  connectedAt: null,
  detail: null,
  endedBy: null,
  negotiated: {
    localEnabled: [],
    remoteEnabled: [],
    binary: false,
    suppressGoAhead: false,
    remoteEcho: false
  }
};

/** Who ended a connection. See `ConnectionState.endedBy`. */
export type ConnectionEnd = 'player' | 'client' | 'realm';

export interface NegotiatedOptions {
  /** Options the local side has agreed to perform (we sent WILL, peer sent DO). */
  localEnabled: string[];
  /** Options the remote side is performing (peer sent WILL, we sent DO). */
  remoteEnabled: string[];
  /** True once the server has requested binary transmission in either direction. */
  binary: boolean;
  /** True while the server has suppressed go-ahead (normal for MUDs). */
  suppressGoAhead: boolean;
  /** True while the server has echo enabled on its side (password prompts). */
  remoteEcho: boolean;
}

/** A decoded chunk of server output, ready for the terminal. */
/**
 * A glyph the console draws beside a line it recognised.
 *
 * Outside the character grid, on purpose: a decoration is an element laid
 * over the cell row, so nothing the server lays out in rows and columns moves
 * and no escape sequence that counts either ever sees it.
 */
/**
 * The pictures the console can lay over a line: a place's kind beside a
 * room's name, and — on a line the client drew itself (`ui.rewrites`) — a
 * body slot, or what putting a thing on would come to. A closed list, so the
 * renderer's glyph table (`marks.ts`) is complete by type.
 */
export const MARK_ICONS = [
  'shop',
  'bank',
  'temple',
  'inn',
  'trainer',
  /* the equip gate, in the pack's own three words */
  'wear',
  'worn',
  'blocked',
  /* where a thing is worn, by the listing's word for the slot */
  'weapon',
  'offhand',
  'head',
  'hands',
  'finger',
  'feet',
  'arms',
  'back',
  'neck',
  'legs',
  'waist',
  'torso',
  'wrist',
  'ears',
  'face',
  'readied',
  'kit',
  /* what can be done with a thing, beside the equip gate above */
  'drop',
  'kept',
  /* the auto-drop list, off and on (`{item.action.autoDrop}`) */
  'auto-drop',
  'auto-dropped'
] as const;
export type MarkIcon = (typeof MARK_ICONS)[number];

/**
 * A glyph laid over cells *inside* a line the client drew, at the column it
 * starts in. Two cells of the row are left blank for it. With `commands` it
 * is a button, sent down the path a keystroke takes; without, a statement,
 * and `label` is the tooltip that says which.
 */
export interface InlineGlyph {
  x: number;
  icon: MarkIcon;
  label: string;
  commands?: string[];
  /**
   * A button that puts the thing on the auto-drop list or takes it off, for
   * main to write (`Invoke.setAutoDrop`). A setting, so it never goes down
   * the keystroke's path; absent on every glyph that sends `commands`.
   */
  autoDrop?: AutoDropPress;
}

/** What an auto-drop glyph's press asks for: this item, put on the list or taken off. */
export interface AutoDropPress {
  item: string;
  on: boolean;
}

export interface TerminalMark {
  /**
   * The glyph for the kind of place, drawn after the line's text and before
   * its buttons, so the line keeps the server's cells (todo 143). Absent on
   * a line the client drew, whose glyphs sit inside it (`inline`), and on a
   * room that offers commands but is no kind of place.
   */
  icon?: MarkIcon;
  /** The tooltip, and what a screen reader gets. */
  label: string;
  /**
   * What can be done here, drawn as buttons after the line's text.
   *
   * The same decoration layer as the glyph and for the same reason — a button
   * inside the grid would move everything the server laid out beside it — so
   * these sit *after* the last cell of the name and its glyph.
   *
   * Absent on a line that recognises a place but offers nothing to do in it,
   * which is most of them: an action exists only where the realm data or the
   * realm's own command table names the exact command, never where the client
   * would have to guess one. A button that sends a command the server does not
   * take is worse than no button — it broadcasts the text to the room.
   */
  actions?: TerminalAction[];
  /**
   * The room's own commands (`go manhole`), written after the line as text
   * where nothing on it can be pressed: a room looked into with `l n`, and a
   * room left behind in the backscroll. On the room stood in they are among
   * `actions`, and the console draws those instead.
   */
  roomCommands?: string[];
  /** Glyphs inside the line, on a line the client drew (`ui.rewrites`). */
  inline?: InlineGlyph[];
  /**
   * The room this name line was printed for, once the character is placed in
   * it. What a click on the name routes to; absent while only the name is
   * known, and on a peeked room, whose name then opens the rooms sharing it.
   */
  room?: RoomReference;
  /**
   * Seconds left on the buff an `st` sheet line restates, when it was printed,
   * written after the line in the server's own form (`(2m)`) where the realm
   * prints none (`SheetTimers`).
   */
  timeLeft?: number;
  /**
   * Another player's change of gear, written over the first of the lines the
   * game printed for it; the rest are left out of the console (`GearSwaps`).
   */
  gear?: GearSwap;
}

/**
 * A button beside a room's name that main runs, rather than one that sends
 * text.
 *
 * The closed list `gear:act` already keeps, applied to the console: what
 * crosses the wire is a name from this list and never a command, because the
 * figures a banking command needs live in main and a renderer composing one
 * would be a second reading of them.
 */
export const TERMINAL_ACTIONS = ['deposit-all'] as const;
export type TerminalActionName = (typeof TERMINAL_ACTIONS)[number];

interface TerminalActionFace {
  /** What the button says. Short — it has to fit on the line's own row. */
  label: string;
  /** The tooltip, and what a screen reader gets: the label alone is terse. */
  title: string;
}

/**
 * A button whose payload is its commands, fixed when the line was drawn.
 *
 * Sent verbatim down the path a keystroke takes, so the tracker observes each
 * one, a walk stands down and the capture records it — the Talk card's rule,
 * for the same reason: a second route to the socket is a second copy of all of
 * that, and copies drift.
 *
 * **A command composed here can only carry facts that do not go stale**, which
 * is why the realm's own exit text is what this shape is for. A *number* must
 * not be baked into one: see `TerminalIntentAction`.
 */
export interface TerminalCommandAction extends TerminalActionFace {
  commands: string[];
  act?: never;
}

/**
 * A button that names an action for main to run when it is pressed.
 *
 * **This exists because a refresh cannot refresh its own ask.** `Deposit All`
 * used to be three commands — `i`, `deposit <n>`, `bank` — composed together
 * when the room's name printed, on the documented belief that "the `i` in
 * front of it is what makes that figure current by the time the deposit is
 * read". It never could: `<n>` was already a literal by then, and all three
 * strings left the client in the same millisecond
 * (`logs/2026-09-04_20-39-52_festus`, t=771361), with the corrected `Wealth:`
 * arriving 71ms after the deposit was already on the wire. The purse had
 * drifted by two levels' training, the vault was asked for 2,200 copper the
 * character did not have, and this server refuses that in **silence** — so the
 * button did nothing, twice, and only worked on the press after a bare Enter
 * happened to reprint the room and compose it again.
 *
 * So the amount is not decided here at all. Main sends the `i`, waits for the
 * listing that answers it, and composes the deposit from *that*. A fact fans
 * out and the action funnels in, which is the shape everything else automated
 * already follows.
 */
export interface TerminalIntentAction extends TerminalActionFace {
  act: TerminalActionName;
  commands?: never;
}

/** One button beside a recognised line. */
export type TerminalAction = TerminalCommandAction | TerminalIntentAction;

export interface StreamChunk {
  /** Monotonic sequence number; lets the renderer detect dropped frames. */
  seq: number;
  /** Epoch ms at which the bytes left the socket. */
  at: number;
  /**
   * What the terminal paints: framed lines and the unterminated tail, escape
   * sequences intact, minus whatever the feed withheld. See `TerminalFeed`.
   */
  text: string;
  /**
   * The marks of the lines in `text` that carry one, by the line id written
   * into the text (`lineIdOf`). Absent on a chunk with nothing to mark, which
   * is nearly all of them.
   */
  marks?: MarkChange[];
  /**
   * The chunk ends on a status line with nothing after it, so the cursor sits
   * where the realm's echo of the next key will land. Absent otherwise. Read
   * by the console's local echo (`lib/localEcho.ts`, todo 20261104-1915-01).
   */
  prompt?: true;
}

/**
 * A marked line's id, carried in the painted text at the start of the line
 * (`LINE_OSC`), so a mark can be changed after the line is on screen and found
 * again on every redraw. Unique within a character's backscroll.
 */
export type LineId = string;

/** What a line is marked with now; null takes its mark off. */
export interface MarkChange {
  id: LineId;
  mark: TerminalMark | null;
}

/**
 * How a framed line was terminated.
 *
 * `repaint` is the one that matters: this game family rewrites its status line
 * in place with `ESC[79D ESC[K` rather than a newline, so CRLF alone does not
 * frame the stream. See docs/reference-codebases.md §2.4.
 */
export type LineTerminator = 'newline' | 'repaint' | 'flush';

/** One framed line of server output, ANSI intact. */
export interface StreamLine {
  /** Monotonic within a session. */
  seq: number;
  at: number;
  /** The line as it arrived, escape sequences included. */
  text: string;
  /** The same with ANSI and the terminator removed — what a parser matches. */
  plain: string;
  terminator: LineTerminator;
  /**
   * The line as the console drew it, where the client drew its own status
   * line in the prompt's place (`ui.rewrites`' prompt row); absent where the
   * realm's own was painted.
   */
  drawn?: string;
}

/** Diagnostic record of a Telnet negotiation exchange. */
export interface TelnetEvent {
  at: number;
  direction: 'in' | 'out';
  /** e.g. "DO TERMINAL-TYPE", "SB NAWS 0 80 0 24 SE" */
  summary: string;
}

/**
 * Where the keyboard was when a plain Enter produced no line (todo 00): this
 * console, another character's console, nothing, or a named control.
 */
export type EnterPlace = 'console' | 'elsewhere' | 'nowhere' | 'control';

/** Every `EnterPlace`, the union's runtime half. */
export const ENTER_PLACES: readonly EnterPlace[] = ['console', 'elsewhere', 'nowhere', 'control'];

/** A plain Enter the window saw and the console never sent, for the capture. */
export interface LostEnter {
  place: EnterPlace;
  /** The control's own description, when `place` is `control`. */
  control: string | null;
  /** The key code the browser reported: 13 for Enter, 229 while an input method holds it. */
  code: number;
}

/** The longest control description a capture keeps; a longer one is cut to this length. */
export const LOST_ENTER_CONTROL_MAX = 200;

/** Narrows a `LostEnter` that crossed the bridge, or rejects it. */
export function asLostEnter(value: unknown): LostEnter | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Partial<LostEnter>;
  if (!ENTER_PLACES.includes(candidate.place as EnterPlace)) return null;
  if (typeof candidate.code !== 'number' || !Number.isInteger(candidate.code)) return null;
  const control =
    typeof candidate.control === 'string'
      ? candidate.control.slice(0, LOST_ENTER_CONTROL_MAX)
      : null;
  return { place: candidate.place as EnterPlace, control, code: candidate.code };
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

/**
 * A window's reported geometry, or null. It crosses IPC on every layout
 * change and goes on the wire as NAWS, so a missing size would throw in the
 * coalescing timer and a non-numeric one would reach the server as `0x0`.
 */
export function asTerminalSize(value: unknown): TerminalSize | null {
  if (typeof value !== 'object' || value === null) return null;
  const { cols, rows } = value as Partial<TerminalSize>;
  return isCount(cols) && isCount(rows) ? { cols, rows } : null;
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

// Presentation defaults — terminal font, scrollback, connection target — live
// in `./config.ts`, which is the single source of truth the YAML options file
// normalises into. Nothing here should restate them.
