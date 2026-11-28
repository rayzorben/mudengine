/**
 * The hunting planner's store for one character, shared by everything on
 * screen that reads it: the Hunting card, the selected spot's slide-out and
 * the sheet and gear panel. The store lives while any of them is mounted and
 * is let go, with what is unsaved written, once the last one has gone.
 */
import { useEffect, useSyncExternalStore } from 'react';

import { HuntPlanStore, type HuntApi } from '../lib/huntPlanStore';
import type { HuntView } from '../lib/huntView';
import type { SessionId } from '@shared/ipc';

interface Held {
  readonly store: HuntPlanStore;
  holders: number;
  /** The let-go that a mount in the same tick cancels: StrictMode unmounts and mounts again at once. */
  letGo: number | undefined;
}

const held = new Map<SessionId, Held>();

function storeFor(api: HuntApi, session: SessionId): Held {
  const had = held.get(session);
  if (had !== undefined) return had;
  const made: Held = { store: new HuntPlanStore(api, session), holders: 0, letGo: undefined };
  held.set(session, made);
  return made;
}

export interface HuntPlan {
  readonly store: HuntPlanStore;
  readonly view: HuntView;
}

/** The planner for `session`, asked of main while this is mounted. */
export function useHuntPlan(api: HuntApi, session: SessionId): HuntPlan {
  const entry = storeFor(api, session);
  const { store } = entry;
  useEffect(() => {
    window.clearTimeout(entry.letGo);
    entry.holders += 1;
    const unwatch = store.watch();
    return () => {
      unwatch();
      entry.holders -= 1;
      entry.letGo = window.setTimeout(() => {
        if (entry.holders > 0 || held.get(session) !== entry) return;
        held.delete(session);
        store.dispose();
      }, 0);
    };
  }, [entry, store, session]);
  const view = useSyncExternalStore(store.subscribe, store.getView);
  return { store, view };
}
