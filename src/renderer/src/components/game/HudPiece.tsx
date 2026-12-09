/**
 * One piece of the game view's HUD, which the player can move (user,
 * 2026-12-08): a press on any part of it that is not a control, dragged,
 * moves it; let go past the window's edge, it opens in a window of its own
 * (`HudWindow`); a double click puts it back in its place. See `mudengine-ui`
 * › `parts/game.md`, *Pieces move*.
 *
 * The piece keeps its own `position: fixed` place from `game.css`: this
 * layer covers the window and is shifted, and a transformed element is the
 * box its fixed children are placed in.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactNode
} from 'react';

import type { HudPlacesApi } from '../../hooks/useHudPlaces';
import { leftTheWindow, screenBox } from '../../lib/cardWindow';
import { viewOf } from '../../lib/dom';
import { followPointer, takesHold } from '../../lib/followPointer';
import { keptInView, NO_SHIFT, type HudPiece as Piece, type HudShift } from '../../lib/gameHud';
import { tuning } from '../../lib/tuning';
import HudWindow from './HudWindow';

export interface HudPieceProps {
  piece: Piece;
  hud: HudPlacesApi;
  /** The shown character's name, for its own window's title; null while unknown. */
  owner: string | null;
  /** Its own window closed: a panel closes with it. */
  onWindowClosed?(): void;
  children: ReactNode;
}

function HudPiece({ piece, hud, owner, onWindowClosed, children }: HudPieceProps) {
  const place = hud.places[piece];
  const shift = place?.shift ?? NO_SHIFT;
  const [dragged, setDragged] = useState<HudShift | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const { move, popOut } = hud;
  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!takesHold(event)) return;
      const drawn = layer.current?.firstElementChild?.getBoundingClientRect();
      if (!drawn) return;
      const view = viewOf(event.currentTarget);
      const from = shift;
      const room = {
        width: view.innerWidth,
        height: view.innerHeight,
        keep: tuning().hudKeepInView
      };
      const at = (dx: number, dy: number): HudShift =>
        keptInView(drawn, from, { dx: from.dx + dx, dy: from.dy + dy }, room);
      stop.current?.();
      stop.current = followPointer(event, tuning().dragSlop, {
        moved: (dx, dy) => setDragged(at(dx, dy)),
        dropped: (dx, dy, release) => {
          setDragged(null);
          stop.current = null;
          if (
            leftTheWindow(release.clientX, release.clientY, {
              width: view.innerWidth,
              height: view.innerHeight
            })
          ) {
            // Its corner where the piece's was under the pointer, so it lands where it was let go.
            popOut(
              piece,
              screenBox({
                x: release.screenX - (event.clientX - drawn.left),
                y: release.screenY - (event.clientY - drawn.top),
                w: drawn.width,
                h: drawn.height
              })
            );
            return;
          }
          move(piece, at(dx, dy));
        },
        pressed: () => {
          stop.current = null;
        },
        cancelled: () => {
          setDragged(null);
          stop.current = null;
        }
      });
    },
    [piece, shift, move, popOut]
  );
  const onDoubleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!takesHold(event)) return;
      if (shift.dx !== 0 || shift.dy !== 0) move(piece, NO_SHIFT);
    },
    [piece, shift, move]
  );

  if (place?.outside) {
    return (
      <HudWindow
        box={place.outside}
        owner={owner}
        hud={hud}
        onClosed={onWindowClosed}
        piece={piece}
      >
        {children}
      </HudWindow>
    );
  }
  const shown = dragged ?? shift;
  return (
    <div
      className="gv-piece"
      data-dragging={dragged === null ? undefined : 'true'}
      data-moved={shift.dx !== 0 || shift.dy !== 0 ? 'true' : undefined}
      data-piece={piece}
      onDoubleClick={onDoubleClick}
      onPointerDown={onPointerDown}
      ref={layer}
      style={{ '--piece-x': `${shown.dx}px`, '--piece-y': `${shown.dy}px` } as CSSProperties}
    >
      {children}
    </div>
  );
}

export default HudPiece;
