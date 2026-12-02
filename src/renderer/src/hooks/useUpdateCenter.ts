/**
 * The window's one answer about updates and its one panel, shared by the pill
 * at the head of the tabs, the palette's command and the settings page's
 * button, which sit in three corners of the tree. `UpdateCenter` (the
 * component) provides it; outside one, nothing is offered and nothing draws.
 */
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

import { useUpdate } from './useUpdate';
import type { UpdateState } from '@shared/update';
import { errorMessage } from '@shared/values';

/** The panel while it is up. */
export interface UpdatePanelAsk {
  /** Offer the Always Update check. Off over the settings page, whose own draft holds it. */
  always: boolean;
}

export interface UpdateCenterState {
  state: UpdateState | null;
  /** Null while the panel is put away. */
  panel: UpdatePanelAsk | null;
  /** The offered commit whose panel has been opened, which stills the pill. */
  seen: string | null;
  /** Open the panel on what is known now. */
  show(): void;
  /** Ask the channel, then open the panel on the answer. Null on a host that does not update itself. */
  check: (() => void) | null;
  /** The same from the settings page. */
  checkFromSettings: (() => void) | null;
  /** Ask the channel from inside the open panel, which then shows the answer. */
  recheck(): void;
  choose(use: boolean): void;
  /** Start the client again now on the chosen build. Every character hangs up. */
  restart(): void;
  close(): void;
}

const NOTHING: UpdateCenterState = {
  state: null,
  panel: null,
  seen: null,
  show: () => undefined,
  check: null,
  checkFromSettings: null,
  recheck: () => undefined,
  choose: () => undefined,
  restart: () => undefined,
  close: () => undefined
};

export const UpdateContext = createContext<UpdateCenterState>(NOTHING);

export function useUpdateCenter(): UpdateCenterState {
  return useContext(UpdateContext);
}

const WITH_ALWAYS: UpdatePanelAsk = { always: true };
const OVER_SETTINGS: UpdatePanelAsk = { always: false };

/** The state behind the context: main's answer, and the panel's opening and hand-back. */
export function useUpdateCenterState(): UpdateCenterState {
  const { state, check, choose } = useUpdate();
  const [panel, setPanel] = useState<UpdatePanelAsk | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  /*
   * What held the caret when the panel opened: the console, or the settings
   * page's button. The panel is drawn outside `App`, so it hands back to that
   * rather than through `returnFocus` (`mudengine-ui` › a dialog over a dialog).
   */
  const opener = useRef<HTMLElement | null>(null);

  const open = useCallback((ask: UpdatePanelAsk, shown: UpdateState | null): void => {
    if (shown === null) return;
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement ? active : null;
    if (shown.offered !== null) setSeen(shown.offered.commit);
    setPanel(ask);
  }, []);

  const show = useCallback(() => open(WITH_ALWAYS, state), [open, state]);
  const checkThen = useCallback(
    (ask: UpdatePanelAsk): void =>
      void check().then(
        (answer) => open(ask, answer),
        // The call itself was lost, which main's own `problem` cannot say: what is known is shown.
        (error: unknown) => {
          console.error(`[update] the check did not come back: ${errorMessage(error)}`);
          open(ask, state);
        }
      ),
    [check, open, state]
  );
  const hosted = state !== null;
  const checkNow = useMemo(
    () => (hosted ? () => checkThen(WITH_ALWAYS) : null),
    [hosted, checkThen]
  );
  const checkFromSettings = useMemo(
    () => (hosted ? () => checkThen(OVER_SETTINGS) : null),
    [hosted, checkThen]
  );

  const close = useCallback((): void => {
    setPanel(null);
    const back = opener.current;
    opener.current = null;
    if (back !== null && back.isConnected) window.requestAnimationFrame(() => back.focus());
  }, []);

  const chooseBuild = useCallback((use: boolean): void => void choose(use), [choose]);
  const recheck = useCallback(
    (): void =>
      void check().catch((error: unknown) => {
        console.error(`[update] the check did not come back: ${errorMessage(error)}`);
      }),
    [check]
  );
  const restart = useCallback(
    (): void =>
      // The client leaves while it answers, so a lost reply is the press working.
      void window.mudengine.restartForUpdate().catch((error: unknown) => {
        console.warn(`[update] no answer to the restart: ${errorMessage(error)}`);
      }),
    []
  );

  return useMemo(
    () => ({
      state,
      panel,
      seen,
      show,
      check: checkNow,
      checkFromSettings,
      recheck,
      choose: chooseBuild,
      restart,
      close
    }),
    [state, panel, seen, show, checkNow, checkFromSettings, recheck, chooseBuild, restart, close]
  );
}
