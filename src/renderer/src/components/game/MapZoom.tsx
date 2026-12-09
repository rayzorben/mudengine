/**
 * The game map's zoom cluster: in, out and back to the character (◎, lit while
 * the map is dragged away). The game view adds its tutorial and reset after
 * them; the Game Map card draws these three alone.
 */
import { memo, type ReactNode, type RefObject } from 'react';

import { t } from '../../lib/i18n';
import type { WorldCanvasHandle } from './WorldCanvas';

/** How much one press zooms. */
const ZOOM_STEP = 1.25;

function MapZoom({
  canvas,
  detached,
  children
}: {
  canvas: RefObject<WorldCanvasHandle>;
  detached: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="gv-hud gv-glass gv-zoom">
      <button
        aria-label={t('game.map.zoomIn')}
        onClick={() => canvas.current?.zoom(ZOOM_STEP)}
        type="button"
      >
        +
      </button>
      <button
        aria-label={t('game.map.zoomOut')}
        onClick={() => canvas.current?.zoom(1 / ZOOM_STEP)}
        type="button"
      >
        −
      </button>
      <button
        aria-label={t('game.map.home')}
        data-on={detached ? 'true' : undefined}
        onClick={() => canvas.current?.follow()}
        type="button"
      >
        ◎
      </button>
      {children}
    </div>
  );
}

export default memo(MapZoom);
