import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useOwnWindow } from '../hooks/useOwnWindow';
import { cardLabel, type CardLayoutApi, type FloatState } from '../lib/cards';
import type { ScreenBox } from '../lib/cardWindow';
import { t } from '../lib/i18n';
import { cardWindowName } from '@shared/cardWindow';
import OwnWindowPortal from './OwnWindowPortal';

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
  const name = cardWindowName(layout.session, float.id);
  // Read when the window says something, which is long after this render.
  const latest = useRef({ float, layout });
  latest.current = { float, layout };
  const at = useCallback(() => latest.current.float.outside, []);
  const events = useMemo(
    () => ({
      moved: (box: ScreenBox) => latest.current.layout.moveOutside(latest.current.float.id, box),
      closed: () => latest.current.layout.bringIn(latest.current.float.id),
      refused: () => latest.current.layout.bringIn(latest.current.float.id, 'refused')
    }),
    []
  );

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

  const root = useOwnWindow(name, at, events, title);
  return <OwnWindowPortal root={root}>{children}</OwnWindowPortal>;
}
