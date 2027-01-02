import { memo, useCallback, useEffect, useRef, useState } from 'react';

import QuestRunBanner from './QuestRunBanner';
import ReadBackConsole from './ReadBackConsole';
import TerminalView, { type TerminalHandle } from './TerminalView';
import PeerControl from './PeerControl';
import MessagePill from './MessagePill';
import { NO_PILLS, type Pill } from '@shared/pills';
import { errorMessage } from '@shared/values';
import { t } from '../lib/i18n';
import { attaches, restores } from '../lib/restore';
import { askInTurn } from '../lib/turns';
import { onePage } from '../lib/pages';
import { documentVisibility, missedWhileHidden, type MissedWhileHidden } from '../lib/hiddenPage';
import { tuning } from '../lib/tuning';
import { fillFrom } from '../hooks/useBackscrollPages';
import { useReadBack } from '../hooks/useReadBack';
import { useLocalEcho } from '../hooks/useLocalEcho';
import { useOffRoundCursor } from '../hooks/useOffRoundCursor';
import { useTypedLine } from '../hooks/useTypedLine';
import type { AttachSnapshot, SessionId } from '@shared/ipc';
import type { TerminalConfig } from '@shared/config';
import type { QuestRunProgress } from '@shared/quests';
import type { WalkProgress } from '@shared/walk';
import type { AutoDropPress, LostEnter, TerminalActionName, TerminalSize } from '@shared/types';
import type { RoomReference } from '@shared/world';
import type { NameIndex } from '../lib/names';
import type { Completer } from '../lib/typedLine';
import type { PopoverAnchor } from '../lib/popover';
import type { MenuItem } from './PopupMenu';
import type { TerminalPalette } from '@shared/themes';

/** What a pane that is not being read reports to the search bar: nothing, and the same nothing every time. */
const NO_RESULT = (): undefined => undefined;

export interface SessionTerminalProps {
  session: SessionId;
  /** Every name this character's realm knows, for the console to recognise. */
  /** The console's name index for this character — the realm's names and the people. */
  index?: NameIndex | null;
  /** A recognised name clicked in the console, and the cell box it sits in. */
  onInspect?(name: string, at: PopoverAnchor): void;
  onSelectPlayer?(session: SessionId, name: string, at: PopoverAnchor): void;
  onSelectGang?(session: SessionId, name: string, at: PopoverAnchor): void;
  /** A slot word in a listing clicked: the slot's quick view, for this character. */
  onSelectSlot?(session: SessionId, slot: string, at: PopoverAnchor): void;
  /** A room's name clicked in the console: the route panel, on the room the line was printed for when known. */
  onChooseRoom?(name: string, room: RoomReference | null): void;
  /** This character's recent rooms and loops, for the right-click menu (`useRecentMenu`). */
  recentMenu?(session: SessionId): Promise<MenuItem[]>;
  /** Whether a pane is currently showing this character. */
  shown: boolean;
  /** Whether this is the pane the keyboard is talking to. */
  focused: boolean;
  /** Which pane it occupies. A character with no pane parks in the focused one. */
  pane: number;
  /** How the panes are laid out, which decides the axis `pane` indexes. */
  flow: 'rows' | 'columns';
  /** Clicking a pane makes it the one the keyboard talks to. */
  onFocusPane(session: SessionId): void;
  settings: TerminalConfig;
  /** Each line's time at the right edge: `terminal.timestamps`, or the palette's toggle. */
  timestamps: boolean;
  fontStack: string;
  palette: TerminalPalette;
  /** Publishes the handle so the window can focus and search this terminal. */
  onHandle(session: SessionId, handle: TerminalHandle | null): void;
  onInput(session: SessionId, data: string): void;
  onResize(session: SessionId, size: TerminalSize): void;
  /** Decoded characters received, for the throughput readout. */
  onChunk(session: SessionId, chars: number): void;
  /** The state this character was in when the terminal attached to it. */
  onSnapshot(session: SessionId, snapshot: AttachSnapshot): void;
  onSearchResult(result: { index: number; count: number } | undefined): void;
  /** The messages shown over the console while they are true; none before the character's view is. */
  pills?: readonly Pill[];
  /** The run of a quest plan main reports for this character, drawn over the console. */
  run: QuestRunProgress;
  /** How far through the walk a running quest is, for the banner. */
  walk: WalkProgress | null;
  onStopRun(session: SessionId): void;
  /** What Tab offers at the statline for this character (`lib/lineCompletion.ts`). */
  completeFor?(session: SessionId, before: string): ReturnType<Completer>;
}

/**
 * One character's terminal, and the whole of its stream lifecycle.
 *
 * There is one of these per loaded character and they all stay mounted. A tab
 * switch shows a different one; it never disposes or recreates a terminal,
 * because an xterm holds the scrollback, the scroll position and the parser
 * state that make a session feel continuous. Rebuilding that on every switch
 * would make moving between characters cost a full backscroll replay, which is
 * exactly the thing a multiboxer does constantly.
 *
 * **The hidden ones are laid out, not removed.** Every terminal occupies the
 * same box and inactive ones are `visibility: hidden`, so each still measures
 * the geometry it would have if shown. That is what keeps NAWS honest: a
 * terminal with no box measures zero, and reporting 0x0 — or a fallback 80x24 —
 * re-wraps the scrollback of a character that is standing still. It also makes
 * hidden terminals unfocusable, which the browser gives us for free and which
 * the focus policy wants anyway.
 *
 * Owning the attach here rather than in the window is what keeps the
 * buffer-until-attached rule local: a session keeps talking during the round
 * trip, and those chunks have to be held back until the retained output has
 * been written or the catch-up lands on top of newer output.
 */
function SessionTerminal({
  session,
  shown,
  focused,
  pane,
  flow,
  onFocusPane,
  settings,
  timestamps,
  fontStack,
  palette,
  onHandle,
  onInput,
  onResize,
  onChunk,
  onSnapshot,
  onSearchResult,
  index,
  onInspect,
  onSelectPlayer,
  onSelectGang,
  onSelectSlot,
  onChooseRoom,
  recentMenu,
  pills = NO_PILLS,
  run,
  walk,
  onStopRun,
  completeFor
}: SessionTerminalProps) {
  const api = window.mudengine;
  const handleRef = useRef<TerminalHandle | null>(null);
  /** Output and notices that arrived before the backscroll was queued, in order. */
  const pending = useRef<Array<(handle: TerminalHandle) => void>>([]);
  const attached = useRef(false);
  const [ready, setReady] = useState(false);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  /** What this console missed while the page was hidden, while its stream is subscribed. */
  const missedRef = useRef<MissedWhileHidden | null>(null);
  const owedRef = useRef(false);
  /**
   * Sent a few screens at attach, so it draws at once (todo 120); it keeps
   * what it gathers after, up to a page. Further back is a copy (`useReadBack`).
   */
  const sent = onePage(tuning().consoleLiveLines, settings.scrollback);
  const liveLines = onePage(tuning().consolePageLines, settings.scrollback);
  const echo = useLocalEcho(handleRef, settings.localEcho);
  const send = useCallback(
    (data: string) => {
      echo.typed(data);
      onInput(session, data);
    },
    [echo, onInput, session]
  );
  // A line typed at the statline is kept until Enter; local echo sees only what is sent.
  const complete = useCallback<Completer>(
    (before) => completeFor?.(session, before) ?? null,
    [completeFor, session]
  );
  const typed = useTypedLine(handleRef, settings.lineOnEnter, send, complete);
  useOffRoundCursor(api, session, handleRef, shown);
  const readBack = useReadBack(handleRef, typed.input);
  const { rewriting, close: closeReadBack, handOut, olderThanLive } = readBack;

  /** The live console written again from main's record: as much as an attach sends. */
  const redrawLive = useCallback(() => {
    const handle = handleRef.current;
    if (handle === null || !attached.current) return;
    echo.reset();
    typed.reset();
    rewriting(true);
    fillFrom(api, session, sent, liveLines, handle, (older) => {
      if (older !== null) olderThanLive(older);
      rewriting(false);
    });
  }, [api, session, sent, liveLines, rewriting, olderThanLive, echo, typed]);
  const redrawRef = useRef(redrawLive);
  redrawRef.current = redrawLive;

  /*
   * A line's time is drawn as its text is parsed, so the lines already held
   * have none when the times are turned on; the live lines are written again
   * and the copy is closed. Off needs nothing: the console lets go of the
   * times it drew.
   */
  const timesDrawn = useRef(timestamps);
  useEffect(() => {
    if (timestamps && !timesDrawn.current && attached.current && handleRef.current !== null) {
      closeReadBack();
      redrawLive();
    }
    timesDrawn.current = timestamps;
  }, [timestamps, closeReadBack, redrawLive]);

  const handleReady = useCallback(
    (handle: TerminalHandle) => {
      handleRef.current = handle;
      /*
       * The window's notices wait behind the backscroll as output does: a
       * console queued behind another's restore waits seconds, and a notice
       * written first ended up above a hundred thousand older lines. A console
       * that owes a redraw drops the notice, since the redraw wipes it: one
       * parked for hours showed only party recaps until its redraw landed.
       */
      onHandle(session, {
        ...handle,
        notice: (message) => {
          if (!attached.current) pending.current.push((to) => to.notice(message));
          else if (missedRef.current?.owed() !== true) handle.notice(message);
        },
        ...handOut(handle)
      });
      setReady(true);
    },
    [onHandle, session, handOut]
  );

  useEffect(() => {
    return () => {
      handleRef.current = null;
      onHandle(session, null);
    };
  }, [onHandle, session]);

  /** This character's output, and nobody else's. */
  useEffect(() => {
    // Nothing is written while the page is hidden, and a console in no pane waits for its redraw (`lib/hiddenPage.ts`).
    const hidden = missedWhileHidden(
      documentVisibility(),
      () => redrawRef.current(),
      () => shownRef.current,
      owedRef.current
    );
    missedRef.current = hidden;
    const stop = api.onData(({ session: from, payload }) => {
      if (from !== session) return;
      onChunk(session, payload.text.length);
      typed.arrived(payload);
      const handle = handleRef.current;
      if (handle && attached.current) {
        // A dropped chunk takes the guesses with it: the redraw on show replaces them, and nothing is undone on a hidden console.
        if (hidden.skip()) {
          echo.reset();
          typed.reset();
        } else handle.write(echo.arrived(payload));
      } else pending.current.push((to) => to.write(payload));
    });
    return () => {
      stop();
      // A redraw still owed is the next subscription's: a parked console can wait hours for its pane.
      owedRef.current = hidden.dispose();
      missedRef.current = null;
    };
  }, [api, session, onChunk, echo, typed]);
  // Put in a pane: what it missed while the page was hidden is drawn now.
  useEffect(() => {
    if (shown) missedRef.current?.cameIntoView();
  }, [shown]);

  /*
   * Its lines marked anew, in order with its output. A hidden page's are
   * drawn on the lines it holds; the redraw when it is shown brings the rest.
   */
  useEffect(
    () =>
      api.onMarks(({ session: from, payload }) => {
        if (from !== session) return;
        const handle = handleRef.current;
        if (handle && attached.current) handle.marks(payload);
        else pending.current.push((to) => to.marks(payload));
      }),
    [api, session]
  );

  /**
   * Attach on mount, detach on unmount.
   *
   * Attaching says "this window is showing that session" and resolves with
   * everything needed to draw it from cold. Main owns the retained output
   * precisely so this is lossless — see docs/profiles.md §6.
   */
  useEffect(() => {
    const handle = handleRef.current;
    if (!ready || !handle) return;

    let live = true;
    let takeBack: (() => void) | null = null;
    attached.current = false;
    echo.reset();
    typed.reset();
    // The shown console keeps the slot free until its own attach arrives.
    const letGo = shownRef.current ? restores.hold() : (): void => {};

    /*
     * Asked in turn, the shown console's first (`attaches`): the answer is the
     * character's whole state, and the next console asks once this one's has
     * arrived, so no hidden character's is on the wire ahead of the shown one.
     */
    const turn = askInTurn(
      attaches,
      () => shownRef.current,
      () => api.attach(session)
    );

    void turn.answered
      .then((snapshot) => {
        if (!live) return;
        // The cards have the snapshot at once; the console waits its turn.
        onSnapshot(session, snapshot);
        olderThanLive(snapshot.backscroll.older);
        /*
         * What arrived during the round trip stays held until the backscroll
         * is queued ahead of it, and the backscroll is queued behind the
         * shown console's (`lib/restore.ts`): a launch parsed every restored
         * backscroll at once, a second-long freeze per character (todo 02).
         */
        const release = (): void => {
          attached.current = true;
          for (const act of pending.current) act(handle);
          pending.current = [];
        };
        if (snapshot.backscroll.text.length === 0) {
          release();
          letGo();
          return;
        }
        takeBack = restores.add({
          shown: () => shownRef.current,
          run: (done) => {
            handle.restore(snapshot.backscroll, done);
            release();
          }
        });
        letGo();
      })
      .catch((error: unknown) => {
        /*
         * A failed attach must not leave this terminal buffering for ever:
         * chunks keep arriving through `onData` regardless, so the retained
         * backscroll is lost but the live stream is still worth showing.
         * Said in the stream itself, because a terminal silently missing its
         * history is indistinguishable from one that has none.
         */
        letGo();
        if (!live) return;
        console.error(`[terminal] attach failed for session ${session}:`, error);
        attached.current = true;
        for (const act of pending.current) act(handle);
        pending.current = [];
        handle.notice(t('terminal.backscrollRestoreFailed', { message: errorMessage(error) }));
      });

    return () => {
      live = false;
      letGo();
      takeBack?.();
      attached.current = false;
      // A console whose turn never came has nothing to detach from.
      if (turn.leave()) void api.detach(session);
    };
  }, [api, session, ready, onSnapshot, olderThanLive, echo, typed]);

  const failedCopy = useCallback((message: string) => handleRef.current?.notice(message), []);
  const resize = useCallback((size: TerminalSize) => onResize(session, size), [onResize, session]);
  // Sent straight to the bridge, as `App` does; nothing between here and main acts on it.
  const lostEnter = useCallback(
    (report: LostEnter) => api.lostEnter(session, report),
    [api, session]
  );

  /*
   * Placed by grid coordinate rather than by document order, which is what lets
   * every character keep a mounted terminal while only some have a pane. Grid
   * items given the same coordinates overlap, so a character with no pane parks
   * in the focused one, hidden — laid out, and therefore still measurable.
   */
  const place =
    flow === 'columns'
      ? { gridColumn: pane + 1, gridRow: 1 }
      : { gridRow: pane + 1, gridColumn: 1 };

  // Addressed at this character, whose console was clicked — not the shown one.
  const selectPlayer = useCallback(
    (name: string, at: PopoverAnchor) => onSelectPlayer?.(session, name, at),
    [onSelectPlayer, session]
  );
  // The same, for a gang: its membership is read out of *this* character's
  // roster and registry, which is not the shown character's.
  const selectGang = useCallback(
    (name: string, at: PopoverAnchor) => onSelectGang?.(session, name, at),
    [onSelectGang, session]
  );
  // And a slot: what this character can wear there, whoever's listing named it.
  const selectSlot = useCallback(
    (slot: string, at: PopoverAnchor) => onSelectSlot?.(session, slot, at),
    [onSelectSlot, session]
  );
  /*
   * A console button main runs, addressed to this terminal's character, not
   * to the focused pane. Nothing crosses but the action's name: the figure a
   * `Deposit All` needs is not knowable until its `i` is answered
   * (`TerminalIntentAction`). Out of `App` (todo 28).
   */
  const act = useCallback(
    (action: TerminalActionName) => void api.terminalAct(session, action),
    [api, session]
  );
  // A rewrite's auto-drop glyph writes this terminal's character's list, for the same reason.
  const autoDrop = useCallback(
    (press: AutoDropPress) => void api.setAutoDrop(session, press.item, press.on),
    [api, session]
  );
  // The banner's Stop is this terminal's character's run, whichever pane has
  // the keyboard — the same reason `act` binds the session above. A press
  // that takes the control away hands the caret back to the console, as
  // jump-to-latest does, rather than leaving it on a node that is gone.
  const stopRun = useCallback(() => onStopRun(session), [onStopRun, session]);
  const focusConsole = useCallback(() => handleRef.current?.focus(), []);
  const recent = useCallback(
    () => recentMenu?.(session) ?? Promise.resolve([]),
    [recentMenu, session]
  );

  return (
    <div
      className="terminal-layer"
      data-focused={focused ? 'true' : 'false'}
      data-shown={shown ? 'true' : 'false'}
      onMouseDown={() => onFocusPane(session)}
      style={place}
    >
      {/* Over this pane rather than docked: `mudengine-ui` › quests, *the run is a banner*. */}
      <QuestRunBanner onSettled={focusConsole} onStop={stopRun} run={run} walk={walk} />
      {/* Another player controlling this character (todo 20261031-1156-01). */}
      <PeerControl api={api} session={session} />
      <MessagePill pills={pills} />
      <TerminalView
        fontStack={fontStack}
        index={index}
        onInput={readBack.input}
        onInspect={onInspect}
        onSelectPlayer={selectPlayer}
        onSelectGang={selectGang}
        onSelectSlot={selectSlot}
        onChooseRoom={onChooseRoom}
        onAct={act}
        onAutoDrop={autoDrop}
        recent={recent}
        onReady={handleReady}
        onResize={resize}
        onLostEnter={lostEnter}
        // Search belongs to the terminal being read, so only the focused pane
        // reports counts into the search bar. One shared no-op for the rest:
        // an arrow written here was a fresh function per render, which made
        // every unfocused terminal re-render on every commit of the window.
        onSearchResult={focused ? onSearchResult : NO_RESULT}
        palette={palette}
        // Every pane reports its own geometry; a character with no pane keeps
        // the last one it was really shown at.
        reportSize={shown}
        settings={settings}
        timestamps={timestamps}
        scrollback={liveLines}
        onEdge={readBack.liveEdge}
      />
      {readBack.open !== null && (
        <ReadBackConsole
          api={api}
          session={session}
          place={readBack.open.place}
          onShown={readBack.shown}
          onClose={readBack.close}
          onGone={readBack.gone}
          onInput={readBack.input}
          onFailed={failedCopy}
          onSearchResult={focused ? onSearchResult : NO_RESULT}
          settings={settings}
          timestamps={timestamps}
          fontStack={fontStack}
          palette={palette}
          index={index}
          onInspect={onInspect}
          onSelectPlayer={selectPlayer}
          onSelectGang={selectGang}
          onSelectSlot={selectSlot}
          onChooseRoom={onChooseRoom}
        />
      )}
    </div>
  );
}

export default memo(SessionTerminal);
