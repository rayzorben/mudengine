/**
 * Tells main which characters a view has on screen while it is up, so the
 * window is sent what only their cards draw (`lib/showing.ts`). Keyed by the
 * ids' values: a list built per render says nothing while it names the same
 * characters, and one that grew says only the newcomer.
 */
import { useEffect, useMemo } from 'react';

import type { IpcApi, SessionId } from '@shared/ipc';
import { shownBy } from '../lib/showing';

/** No id holds a newline, so the list is its ids joined by one. */
const BETWEEN = '\n';

export function useShowing(api: Pick<IpcApi, 'showing'>, sessions: readonly SessionId[]): void {
  const view = useMemo(() => shownBy(api), [api]);
  const key = sessions.join(BETWEEN);
  useEffect(() => {
    view.show(key === '' ? [] : key.split(BETWEEN));
  }, [view, key]);
  useEffect(() => () => view.show([]), [view]);
}
