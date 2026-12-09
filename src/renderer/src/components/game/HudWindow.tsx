import { useCallback, useMemo, useRef, type ReactNode } from 'react';

import { gamePieceWindowName } from '@shared/cardWindow';
import type { HudPlacesApi } from '../../hooks/useHudPlaces';
import { useOwnWindow } from '../../hooks/useOwnWindow';
import type { ScreenBox } from '../../lib/cardWindow';
import { hudLabel, type HudPiece } from '../../lib/gameHud';
import { t } from '../../lib/i18n';
import OwnWindowPortal from '../OwnWindowPortal';

export interface HudWindowProps {
  piece: HudPiece;
  /** Where its window opens. */
  box: ScreenBox;
  /** The shown character's name for the title; null while unknown. */
  owner: string | null;
  hud: Pick<HudPlacesApi, 'moveOutside' | 'bringIn'>;
  /** The player closed the window, after the piece is back in the view. */
  onClosed?(): void;
  children: ReactNode;
}

/**
 * A piece of the game view's HUD in a window of its own (user, 2026-12-08),
 * drawn into through a portal as a card's own window is, so it keeps its
 * state and the one connection. React carries its keys and presses up to the
 * view's command layer, as if it were still there.
 */
export default function HudWindow({ piece, box, owner, hud, onClosed, children }: HudWindowProps) {
  // Read when the window says something, which is long after this render.
  const latest = useRef({ box, hud, onClosed });
  latest.current = { box, hud, onClosed };
  const at = useCallback(() => latest.current.box, []);
  const events = useMemo(
    () => ({
      moved: (moved: ScreenBox) => latest.current.hud.moveOutside(piece, moved),
      closed: () => {
        latest.current.hud.bringIn(piece, 'closed');
        latest.current.onClosed?.();
      },
      refused: () => latest.current.hud.bringIn(piece, 'refused')
    }),
    [piece]
  );
  const root = useOwnWindow(
    gamePieceWindowName(piece),
    at,
    events,
    owner === null
      ? hudLabel(piece)
      : t('game.hud.windowTitle', { piece: hudLabel(piece), characterName: owner }),
    'game-piece-window'
  );
  return (
    <OwnWindowPortal root={root}>
      <div className="gv-root gv-piece-alone" data-piece={piece}>
        {children}
      </div>
    </OwnWindowPortal>
  );
}
