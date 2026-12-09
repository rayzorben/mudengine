import { useCallback, useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';

import { useOwnWindow } from '../../hooks/useOwnWindow';
import {
  centredOnThisWindow,
  describeOutside,
  readScreenBox,
  type ScreenBox
} from '../../lib/cardWindow';
import { viewOf } from '../../lib/dom';
import { t } from '../../lib/i18n';
import { readStored, writeStored } from '../../lib/storage';
import { GAME_WINDOW_NAME } from '@shared/cardWindow';
import OwnWindowPortal from '../OwnWindowPortal';

/** Where the game view's own window last stood, so it opens there again. */
const BOX_KEY = 'mudengine.gameView.window';

export interface GameWindowProps {
  /** The shown character's name for the window's title, once known. */
  characterName: string | null;
  /** The game view's command layer, which takes the caret when the window opens. */
  home: RefObject<HTMLDivElement>;
  /** Says what happened to the window in the shown character's activity log. */
  record(change: string): void;
  /** The player closed the window, or the browser refused to open it. */
  onGone(): void;
  children: ReactNode;
}

/**
 * The game view in a window of its own (user, 2026-12-08), so the classic
 * view and the game view stand side by side, on one monitor or two. The
 * window is a blank one drawn into through a portal, as a card's own window
 * is (`lib/cardWindow.ts`), so the view keeps the one connection and every
 * character's state. It follows the shown character: `App` keys the view
 * inside it, never this, so a change of character keeps the window.
 */
export default function GameWindow({
  characterName,
  home,
  record,
  onGone,
  children
}: GameWindowProps) {
  // Read when the window says something, which is long after this render.
  const latest = useRef({ record, onGone });
  latest.current = { record, onGone };
  // Closed by the player or refused, which was said then; otherwise said when the view leaves it.
  const gone = useRef(false);
  useEffect(
    () => () => {
      if (!gone.current) latest.current.record(describeOutside('closed'));
    },
    []
  );
  // Where it last stood, else over this window at this window's size.
  const at = useCallback((): ScreenBox => {
    const box =
      readStored(
        BOX_KEY,
        (stored) => readScreenBox(JSON.parse(stored)),
        () => null
      ) ?? centredOnThisWindow({ w: window.innerWidth, h: window.innerHeight });
    latest.current.record(describeOutside(box));
    return box;
  }, []);
  const events = useMemo(
    () => ({
      moved: (box: ScreenBox) => {
        writeStored(BOX_KEY, JSON.stringify(box));
        latest.current.record(describeOutside(box));
      },
      closed: () => {
        gone.current = true;
        latest.current.record(describeOutside('closed'));
        latest.current.onGone();
      },
      refused: () => {
        gone.current = true;
        latest.current.record(describeOutside('refused', 'classic view'));
        latest.current.onGone();
      }
    }),
    []
  );
  const title =
    characterName === null
      ? t('palette.view.gameViewLabel')
      : t('game.windowTitle', { characterName });
  const root = useOwnWindow(GAME_WINDOW_NAME, at, events, title, 'game-window');

  // The view's command layer has the caret in its window, as it has in this one.
  useEffect(() => {
    if (root === null) return;
    const view = viewOf(root);
    view.focus();
    const frame = view.requestAnimationFrame(() => home.current?.focus());
    return () => view.cancelAnimationFrame(frame);
  }, [root, home]);

  return <OwnWindowPortal root={root}>{children}</OwnWindowPortal>;
}
