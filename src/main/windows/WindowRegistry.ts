/**
 * Which windows exist, and which sessions each one is showing. Sessions belong
 * to the app (docs/profiles.md §4): a window attaches to what it displays, and
 * closing one never reaches the socket. Who receives a push has one answer,
 * here, in tiers: `toAttached` for the byte stream; `toDiagnostics` and
 * `toDebugging` for the per-line feeds, each behind a flag of its own that the
 * window sets; `toBlockReaders` for a block, to every window where every
 * window reads it and else to those that said they read them all; `toShowing`
 * for what only a character's own cards draw, to the windows with it on
 * screen; `toAll` for the coalesced facts the tab rail draws for every
 * character. Not typed
 * against Electron's `BrowserWindow`, so cross-talk between sessions is tested
 * without a browser. See mudengine-session › `parts/hosts.md` › *Who is sent a push*.
 */
import type { Addressed, SessionId, ShownPush } from '../../shared/ipc';

/** The part of a window this registry needs. `BrowserWindow` satisfies it. */
export interface WindowLike {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

interface Entry {
  window: WindowLike;
  attached: Set<SessionId>;
  /** Whether this window asked for the per-line diagnostics feed. */
  diagnostics: boolean;
  /** Whether this window is showing the debug view. Its own flag, apart from `diagnostics`. */
  debugging: boolean;
  /** The characters this window reads every block of (`Send.everyBlock`). */
  everyBlock: Set<SessionId>;
  /** The characters this window has on screen (`Send.showing`). */
  showing: Set<SessionId>;
  /** Per character off screen, the channels of `toShowing` this window was not sent since it last held them. */
  missed: Map<SessionId, Set<ShownPush>>;
}

export class WindowRegistry {
  private readonly entries = new Map<number, Entry>();

  add(window: WindowLike): void {
    this.entries.set(window.id, {
      window,
      attached: new Set(),
      diagnostics: false,
      debugging: false,
      everyBlock: new Set(),
      showing: new Set(),
      missed: new Map()
    });
  }

  remove(windowId: number): void {
    this.entries.delete(windowId);
  }

  /** Every live window, for anything that publishes per window rather than to all. */
  ids(): number[] {
    return [...this.live()].map((entry) => entry.window.id);
  }

  /**
   * One window, by id.
   *
   * The session roster is per window now — which characters have tabs there —
   * so there is something that genuinely differs between windows to send, where
   * `toAll` and `toAttached` both answer questions that do not.
   */
  toWindow(windowId: number, channel: string, payload: unknown): void {
    for (const entry of this.live()) {
      if (entry.window.id === windowId) entry.window.send(channel, payload);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  /** Sessions the given window is showing. */
  attachments(windowId: number): SessionId[] {
    return [...(this.entries.get(windowId)?.attached ?? [])];
  }

  /** The attach that follows hands the window everything as it stands, so it has missed nothing. */
  attach(windowId: number, session: SessionId): void {
    const entry = this.entries.get(windowId);
    entry?.attached.add(session);
    entry?.missed.delete(session);
  }

  detach(windowId: number, session: SessionId): void {
    const entry = this.entries.get(windowId);
    entry?.attached.delete(session);
    entry?.missed.delete(session);
  }

  /** Every window showing a session, so a pop-out knows whether it is the last. */
  viewers(session: SessionId): number[] {
    return [...this.entries.values()]
      .filter((entry) => entry.attached.has(session))
      .map((entry) => entry.window.id);
  }

  /** The byte stream: only to windows actually showing that session. */
  toAttached<T>(channel: string, message: Addressed<T>): void {
    for (const entry of this.live()) {
      if (entry.attached.has(message.session)) entry.window.send(channel, message);
    }
  }

  /** A window opened or closed its diagnostics feed. */
  setDiagnostics(windowId: number, on: boolean): void {
    const entry = this.entries.get(windowId);
    if (entry) entry.diagnostics = on;
  }

  /** The per-line feed: attached windows that asked to see it. */
  toDiagnostics<T>(channel: string, message: Addressed<T>): void {
    for (const entry of this.live()) {
      if (entry.diagnostics && entry.attached.has(message.session)) {
        entry.window.send(channel, message);
      }
    }
  }

  /** A window opened or closed the debug view. */
  setDebugging(windowId: number, on: boolean): void {
    const entry = this.entries.get(windowId);
    if (entry) entry.debugging = on;
  }

  /** The debug feed: attached windows showing the view, and no others. */
  toDebugging<T>(channel: string, message: Addressed<T>): void {
    for (const entry of this.live()) {
      if (entry.debugging && entry.attached.has(message.session)) {
        entry.window.send(channel, message);
      }
    }
  }

  /** A window started or stopped showing a view that reads every block of `session`. */
  setEveryBlock(windowId: number, session: SessionId, on: boolean): void {
    const reads = this.entries.get(windowId)?.everyBlock;
    if (on) reads?.add(session);
    else reads?.delete(session);
  }

  /**
   * A block: to every window where every window reads it (`readByAll`), else
   * to the windows that said they read every block of its character. Nine
   * characters' blocks, 56 a second, went to every tab, which dropped 95% of
   * them on arrival (2026-12-14).
   */
  toBlockReaders<T>(channel: string, message: Addressed<T>, readByAll: boolean): void {
    for (const entry of this.live()) {
      if (readByAll || entry.everyBlock.has(message.session)) entry.window.send(channel, message);
    }
  }

  /**
   * A window put a character on screen, or took it off. Putting it on answers
   * the channels of `toShowing` the window missed while it was off, which its
   * caller sends as they stand now: a window that missed nothing is sent
   * nothing, and a finds list of 500 KB is not sent again per change of tab.
   */
  setShowing(windowId: number, session: SessionId, on: boolean): readonly ShownPush[] {
    const entry = this.entries.get(windowId);
    if (entry === undefined) return [];
    if (!on) {
      entry.showing.delete(session);
      return [];
    }
    entry.showing.add(session);
    const owed = entry.missed.get(session);
    entry.missed.delete(session);
    return owed === undefined ? [] : [...owed];
  }

  /**
   * What only a character's own cards draw (`SHOWN_PUSHES`): to the windows
   * with it on screen, and to every window when `readByAll`. A window passed
   * over is owed the channel when it puts the character on screen
   * (`setShowing`). Nine characters' traces, fight results and finds went to
   * every tab, each of which draws one character's (2026-12-15).
   */
  toShowing<T>(channel: ShownPush, message: Addressed<T>, readByAll: boolean): void {
    const { session } = message;
    for (const entry of this.live()) {
      if (readByAll || entry.showing.has(session)) {
        entry.window.send(channel, message);
        entry.missed.get(session)?.delete(channel);
        continue;
      }
      const missed = entry.missed.get(session);
      if (missed === undefined) entry.missed.set(session, new Set([channel]));
      else missed.add(channel);
    }
  }

  /** Coalesced facts, and app-level payloads: to every live window. */
  toAll(channel: string, payload: unknown): void {
    for (const entry of this.live()) entry.window.send(channel, payload);
  }

  /**
   * Drops windows that have been destroyed as it goes.
   *
   * `closed` is not guaranteed to have fired before the next push — a window
   * torn down during a burst would otherwise be sent to, and `send` on a
   * destroyed `webContents` throws.
   */
  private *live(): Generator<Entry> {
    for (const [id, entry] of this.entries) {
      if (entry.window.isDestroyed()) {
        this.entries.delete(id);
        continue;
      }
      yield entry;
    }
  }
}
