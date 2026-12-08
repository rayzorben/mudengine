/**
 * Whose drawn portrait is shown whole over the window, from the Self card's
 * picture or the palette: a plain `useState` like the help page, whose close
 * hands the caret back to the console.
 */
import { useCallback, useState } from 'react';

import type { SessionId } from '@shared/ipc';

export interface PortraitViewerState {
  /** The character whose portrait is up, or null. */
  viewing: SessionId | null;
  view(session: SessionId): void;
  close(): void;
}

export function usePortraitViewer(returnFocus: () => void): PortraitViewerState {
  const [viewing, setViewing] = useState<SessionId | null>(null);
  const view = useCallback((session: SessionId) => setViewing(session), []);
  const close = useCallback(() => {
    setViewing(null);
    returnFocus();
  }, [returnFocus]);
  return { viewing, view, close };
}
