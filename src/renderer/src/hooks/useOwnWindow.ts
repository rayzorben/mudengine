/**
 * A blank window of its own that this window draws into (`lib/cardWindow.ts`):
 * a card's (`CardWindow`) or the game view's (`GameWindow`). Opened once per
 * name, titled, and given up when the caller unmounts.
 */
import { useEffect, useRef, useState } from 'react';

import { openCardWindow, type ScreenBox } from '../lib/cardWindow';

export interface OwnWindowEvents {
  /** The player moved or sized the window. */
  moved(box: ScreenBox): void;
  /** The player closed the window. */
  closed(): void;
  /** The browser refused to open it (a pop-up blocker with no click behind the ask). Said once. */
  refused(): void;
}

/**
 * The element in the window to draw into, or null until it is open or when it
 * was refused. `at` is read once, when the window opens.
 */
export function useOwnWindow(
  name: string,
  at: () => ScreenBox,
  events: OwnWindowEvents,
  title: string,
  className?: string
): HTMLElement | null {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  // Read when the window says something, which is long after this render.
  const latest = useRef({ at, events });
  latest.current = { at, events };
  // Said once: under StrictMode the effect runs twice.
  const refused = useRef(false);

  useEffect(() => {
    const opened = openCardWindow(
      name,
      latest.current.at(),
      {
        moved: (box) => latest.current.events.moved(box),
        closed: () => latest.current.events.closed()
      },
      className
    );
    if (opened === null) {
      if (!refused.current) latest.current.events.refused();
      refused.current = true;
      return;
    }
    setRoot(opened.root);
    return () => {
      setRoot(null);
      opened.release();
    };
  }, [name, className]);

  useEffect(() => {
    if (root !== null) root.ownerDocument.title = title;
  }, [root, title]);

  return root;
}
