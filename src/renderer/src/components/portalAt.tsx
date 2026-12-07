import type { ReactNode, ReactPortal } from 'react';
import { createPortal } from 'react-dom';

import { OverlayRootContext } from '../hooks/useOverlayRoot';
import { overlayRoot, type PopoverSpot } from '../lib/popover';

/**
 * A slide-out panel, drawn on the body of the window its anchor is in. A
 * popup opened from the panel (its copy menu, a dropdown's list) is told the
 * same body, since the panel is under `App` in React's tree and not under the
 * card that opened it.
 */
export function portalAt(panel: ReactNode, spot: PopoverSpot): ReactPortal {
  const root = overlayRoot(spot);
  return createPortal(
    <OverlayRootContext.Provider value={root}>{panel}</OverlayRootContext.Provider>,
    root
  );
}
