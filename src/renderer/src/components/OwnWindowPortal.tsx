import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { OverlayRootContext } from '../hooks/useOverlayRoot';

/**
 * Draws into a window of its own (`useOwnWindow`), with the popups it opens
 * drawn there too, or nothing while that window is not open.
 */
export default function OwnWindowPortal({
  root,
  children
}: {
  root: HTMLElement | null;
  children: ReactNode;
}) {
  if (root === null) return null;
  return createPortal(
    <OverlayRootContext.Provider value={root.ownerDocument.body}>
      {children}
    </OverlayRootContext.Provider>,
    root
  );
}
