/**
 * The lap of the loop the route panel opened on, asked once the panel shows
 * it, so opening never waits on two dozen plans.
 */
import { useEffect, useState } from 'react';

import type { LoopJoining } from '../lib/loops';
import type { LoopLap } from '@shared/movement';
import { errorMessage } from '@shared/values';

/** The lap; undefined while it is on its way, null with no loop or none to plan. */
export function useLoopLap(joining: LoopJoining | null): LoopLap | null | undefined {
  const [held, setHeld] = useState<{ of: LoopJoining; lap: LoopLap | null } | null>(null);
  useEffect(() => {
    if (joining === null) return;
    let live = true;
    void joining
      .lap()
      .then((lap) => {
        if (live) setHeld({ of: joining, lap });
      })
      .catch((error) => {
        // The way to the loop is still drawn, so the cause goes to the console.
        console.error(`[route] the loop's lap: ${errorMessage(error)}`);
        if (live) setHeld({ of: joining, lap: null });
      });
    return () => {
      live = false;
    };
  }, [joining]);
  if (joining === null) return null;
  return held?.of === joining ? held.lap : undefined;
}
