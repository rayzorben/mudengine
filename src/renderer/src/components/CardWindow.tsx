import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { OverlayRootContext } from '../hooks/useOverlayRoot';
import { cardLabel, type CardLayoutApi, type FloatState } from '../lib/cards';
import { openCardWindow, type ScreenBox } from '../lib/cardWindow';
import { t } from '../lib/i18n';
import { cardWindowName } from '@shared/cardWindow';

export interface CardWindowProps {
  /** The float standing outside, and the box its window opens at. */
  float: FloatState & { outside: ScreenBox };
  /** The arrangement it belongs to, which is told where the window goes. */
  layout: Pick<CardLayoutApi, 'session' | 'moveOutside' | 'bringIn'>;
  children: ReactNode;
}

/**
 * A card drawn in a window of its own, so it can stand on another monitor.
 *
 * The window is blank and this window draws into it through a portal, so the
 * card is the same card: its state, its callbacks and its character. Closing
 * the window floats the card over the console again, and so does a browser
 * that refuses to open it. `lib/cardWindow.ts` owns the window; `lib/dom.ts`
 * says what code a card reaches may not assume about the window it is in.
 *
 * Mounted once per character and card (`FloatLayer` keys it by the window's
 * name), so one character's card is never drawn in another's window.
 */
export default function CardWindow({ float, layout, children }: CardWindowProps) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const name = cardWindowName(layout.session, float.id);
  // Read when the window says something, which is long after this render.
  const latest = useRef({ float, layout });
  latest.current = { float, layout };
  // Said once: under StrictMode the effect runs twice on the same arrangement.
  const refused = useRef(false);

  useEffect(() => {
    const { float: at, layout: cards } = latest.current;
    const opened = openCardWindow(name, at.outside, {
      moved: (box) => latest.current.layout.moveOutside(latest.current.float.id, box),
      closed: () => latest.current.layout.bringIn(latest.current.float.id)
    });
    if (opened === null) {
      if (!refused.current) cards.bringIn(at.id, 'refused');
      refused.current = true;
      return;
    }
    setRoot(opened.root);
    return () => {
      setRoot(null);
      opened.release();
    };
  }, [name]);

  // Named for its character once main says who that is; the card's name until then.
  const [owner, setOwner] = useState<string | null>(null);
  const { session } = layout;
  useEffect(() => {
    let current = true;
    void window.mudengine.listSessions().then((roster) => {
      if (current) setOwner(roster.find((each) => each.id === session)?.name ?? null);
    });
    return () => {
      current = false;
    };
  }, [session]);
  const cardTitle = cardLabel(float.id);
  const title =
    owner === null ? cardTitle : t('cards.chrome.windowTitle', { cardTitle, characterName: owner });
  useEffect(() => {
    if (root !== null) root.ownerDocument.title = title;
  }, [root, title]);

  if (root === null) return null;
  return createPortal(
    <OverlayRootContext.Provider value={root.ownerDocument.body}>
      {children}
    </OverlayRootContext.Provider>,
    root
  );
}
