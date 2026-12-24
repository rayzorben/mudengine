/**
 * The way the route panel shows, cut into boxes by main (`Invoke.routeBoxes`).
 * Asked once per way: a plan answered again with the same steps keeps the
 * picture and the page the reader is on.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { errorMessage } from '@shared/values';
import type { RouteBox } from '@shared/routeBoxes';
import type { Route } from '@shared/world';

/** Asks main for a way's boxes; none where there is nothing to draw. */
export type LoadRouteBoxes = (way: Route) => Promise<RouteBox[]>;

export interface WayBoxes {
  /** The way the boxes draw: a new one is a new picture. */
  key: string;
  /** Undefined while it is on its way; null where main could not draw one. */
  boxes: RouteBox[] | null | undefined;
}

export function useRouteBoxes(load: LoadRouteBoxes, way: Route | null): WayBoxes {
  const key = useMemo(
    () => way?.steps.map((step) => `${step.from} ${step.command}`).join('|') ?? '',
    [way]
  );
  const [held, setHeld] = useState<{ key: string; boxes: RouteBox[] | null } | null>(null);
  const asked = useRef(way);
  asked.current = way;
  useEffect(() => {
    if (asked.current === null || key === '') return;
    let live = true;
    void load(asked.current)
      .then((boxes) => {
        if (live) setHeld({ key, boxes: boxes.length === 0 ? null : boxes });
      })
      .catch((error) => {
        // The panel falls back to the map of the destination, so the cause goes to the console.
        console.error(`[route] the way's map: ${errorMessage(error)}`);
        if (live) setHeld({ key, boxes: null });
      });
    return () => {
      live = false;
    };
  }, [load, key]);
  if (key === '') return { key, boxes: null };
  return { key, boxes: held?.key === key ? held.boxes : undefined };
}
