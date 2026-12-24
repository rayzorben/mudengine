/**
 * The way the route panel shows, drawn whole by main (`Invoke.routeSheet`).
 * Asked once per way: a plan answered again with the same steps keeps the
 * picture and the page the reader is on.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { errorMessage } from '@shared/values';
import type { RouteSheet } from '@shared/routeLegs';
import type { Route } from '@shared/world';

/** Asks main for a way's sheet; null where there is nothing to draw. */
export type LoadRouteSheet = (way: Route) => Promise<RouteSheet | null>;

export interface WaySheet {
  /** The way the sheet draws: a new one is a new picture. */
  key: string;
  /** Undefined while it is on its way; null where main could not draw one. */
  sheet: RouteSheet | null | undefined;
}

export function useRouteSheet(load: LoadRouteSheet, way: Route | null): WaySheet {
  const key = useMemo(
    () => way?.steps.map((step) => `${step.from} ${step.command}`).join('|') ?? '',
    [way]
  );
  const [held, setHeld] = useState<{ key: string; sheet: RouteSheet | null } | null>(null);
  const asked = useRef(way);
  asked.current = way;
  useEffect(() => {
    if (asked.current === null || key === '') return;
    let live = true;
    void load(asked.current)
      .then((sheet) => {
        if (live) setHeld({ key, sheet });
      })
      .catch((error) => {
        // The panel falls back to the map of the destination, so the cause goes to the console.
        console.error(`[route] the way's map: ${errorMessage(error)}`);
        if (live) setHeld({ key, sheet: null });
      });
    return () => {
      live = false;
    };
  }, [load, key]);
  if (key === '') return { key, sheet: null };
  return { key, sheet: held?.key === key ? held.sheet : undefined };
}
