/**
 * The body a popup opened from here is drawn on. A card standing in a window
 * of its own (`CardWindow`) provides that window's body, so its menus and its
 * settings panel open in the window the card is in. Everywhere else it is
 * this window's. A panel drawn from `App`'s slot is not under a card in
 * React's tree and asks its anchor instead (`overlayRoot`, `lib/popover.ts`).
 */
import { createContext, useContext } from 'react';

export const OverlayRootContext = createContext<HTMLElement | null>(null);

export function useOverlayRoot(): HTMLElement {
  return useContext(OverlayRootContext) ?? document.body;
}
