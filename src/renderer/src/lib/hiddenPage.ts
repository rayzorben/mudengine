/**
 * A console writes nothing while the page is hidden, and is redrawn from
 * main's backscroll when it is shown. A hidden page's timers are throttled to
 * a second or a minute, and xterm parses on those timers, 12ms a turn: a tab
 * left hidden overnight was eight minutes behind the game when shown, still
 * parsing the night (web.log, 2026-10-13). A redraw waits behind what xterm
 * has queued, so the console drops what arrives while hidden instead of
 * queueing it.
 */

/** Whether the page is hidden, and word when it is shown again. */
export interface PageVisibility {
  hidden(): boolean;
  /** Called each time the page is shown; returns the unsubscribe. */
  onShown(listener: () => void): () => void;
}

export function documentVisibility(doc: Document = document): PageVisibility {
  return {
    hidden: () => doc.visibilityState === 'hidden',
    onShown: (listener) => {
      const heard = (): void => {
        if (doc.visibilityState === 'visible') listener();
      };
      doc.addEventListener('visibilitychange', heard);
      return () => doc.removeEventListener('visibilitychange', heard);
    }
  };
}

export interface MissedWhileHidden {
  /** Asked per chunk: true drops it, and the console is redrawn once shown. */
  skip(): boolean;
  /**
   * Whether a redraw is owed. A notice is printed by the console and is not in
   * main's backscroll, so the redraw wipes one printed before it.
   */
  owed(): boolean;
  /** The console was put in a pane: one that missed something is redrawn now. */
  cameIntoView(): void;
  /** Stops listening. Answers whether a redraw is still owed, for whoever listens next. */
  dispose(): boolean;
}

/**
 * @param inView Whether the console is in a pane. One that is not waits for
 *   its redraw until it is: a phone coming back to the tab redrew all seven
 *   consoles at once, a page of backscroll asked for and parsed for each,
 *   when one was on screen. Until then it stays as it was and drops what
 *   arrives, since the redraw replaces all of it.
 * @param owed A redraw the listener before this one still owed (`dispose`).
 */
export function missedWhileHidden(
  page: PageVisibility,
  redraw: () => void,
  inView: () => boolean = () => true,
  owed = false
): MissedWhileHidden {
  let missed = owed;
  const catchUp = (): void => {
    if (!missed || page.hidden() || !inView()) return;
    missed = false;
    redraw();
  };
  const stop = page.onShown(catchUp);
  return {
    skip: () => {
      if (!page.hidden() && (!missed || inView())) return false;
      missed = true;
      return true;
    },
    owed: () => missed,
    cameIntoView: catchUp,
    dispose: () => {
      stop();
      return missed;
    }
  };
}
