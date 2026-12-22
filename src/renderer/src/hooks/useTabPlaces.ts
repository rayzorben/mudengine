/**
 * The tab keys that move a character: to a window of its own, beside the
 * console showing, and back (2026-12-21). Each is one press of a call that was
 * already there (`popOut`, `popIn`, `PaneArrangement.addPane`), so the
 * activity log has each through the window call or the pane record.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

import { awayFrom, placeOf, type TabPlace } from '../lib/tabPlaces';
import type { PaneArrangement } from './usePanes';
import type { IpcApi, ProfileSummary, SessionId, SessionSummary } from '@shared/ipc';
import { errorMessage } from '@shared/values';

export type TabPlacesApi = Pick<IpcApi, 'host' | 'popOut' | 'popIn' | 'raiseWindowOf'>;

/** The panes as the rail reads them. */
export type RailPanes = Pick<PaneArrangement, 'panes' | 'room' | 'addPane' | 'closePaneOf'>;

export interface TabPlaces {
  placeOf(id: SessionId): TabPlace;
  /** Whether this window can give `id` a window of its own. */
  canPopOut: boolean;
  /** Whether a pane is left for one more console beside the ones showing. */
  besideRoom: boolean;
  shown(id: SessionId): boolean;
  popOut(id: SessionId): void;
  popIn(id: SessionId): void;
  beside(id: SessionId): void;
  unBeside(id: SessionId): void;
  raise(id: SessionId): void;
  /** The characters in a window of their own, listed by the main window. */
  away: readonly ProfileSummary[];
  /** Why the last move was refused, or null. */
  refused: string | null;
}

/** @param sessions This window's own tabs (`ownTabs`), in rail order. */
export function useTabPlaces(
  api: TabPlacesApi,
  arrange: RailPanes,
  sessions: readonly SessionSummary[],
  profiles: readonly ProfileSummary[]
): TabPlaces {
  const [refused, setRefused] = useState<string | null>(null);
  const answered = useCallback((asked: Promise<string | null>) => {
    setRefused(null);
    asked.then(setRefused, (error: unknown) => setRefused(errorMessage(error)));
  }, []);
  // A refusal says why the last press did nothing; the next arrangement main pushes ends it.
  useEffect(() => setRefused(null), [profiles]);

  const { panes, room, addPane, closePaneOf } = arrange;

  return useMemo<TabPlaces>(
    () => ({
      placeOf: (id) => placeOf(id, panes, profiles),
      canPopOut: api.host !== 'web' && sessions.length > 1,
      besideRoom: room,
      shown: (id) => panes.includes(id),
      popOut: (id) => answered(api.popOut(id)),
      popIn: (id) => answered(api.popIn(id)),
      beside: addPane,
      unBeside: closePaneOf,
      raise: (id) => answered(api.raiseWindowOf(id)),
      away: awayFrom(sessions, profiles),
      refused
    }),
    [addPane, answered, api, closePaneOf, panes, profiles, refused, room, sessions]
  );
}
