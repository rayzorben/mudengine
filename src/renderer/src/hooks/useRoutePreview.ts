/**
 * The Map card's found room and the route preview to it: the room, whether a
 * route was asked for and from where, the route cut into legs, and which leg
 * is on screen.
 *
 * Finding a room plans nothing (user, 2026-12-06): the map moves to it, and
 * a route is asked for after, from the character's room or a picked one. The
 * character's room is read when the plan is asked for rather than followed,
 * so the character walking on does not replan a preview somebody is paging
 * through. A late answer to an older pair is dropped. See `mudengine-ui` ›
 * `parts/map.md` › *The route preview*.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { t } from '../lib/i18n';
import type { RoutePage, RoutePages } from '@shared/routeLegs';
import { errorMessage } from '@shared/values';
import type { RoomId } from '@shared/world';

/** A room the reader picked, with the name shown for it. */
export interface PickedRoom {
  id: RoomId;
  name: string;
}

export interface RoutePreview {
  /** The room found, which the map is on; null while nothing is found. */
  to: PickedRoom | null;
  /** Whether a route to the found room was asked for. */
  routed: boolean;
  /** The start picked for the route; null is the character's room. */
  from: PickedRoom | null;
  /** Moves the map to a room, with no route; null lets the room go. */
  find(room: PickedRoom | null): void;
  /** Asks for the route to the found room, from `start` or the character's room. */
  routeFrom(start: PickedRoom | null): void;
  /** Drops the route and keeps the found room. */
  unroute(): void;
  /** The legs of the planned route; empty while none is planned. */
  legs: RoutePage[];
  /** The leg on screen, an index into `legs`. */
  leg: number;
  page(index: number): void;
  /** Why no route is shown: the plan's refusal, a failure, or no start. */
  refused: string | null;
  planning: boolean;
  /** Drops the found room, the route and the start. */
  clear(): void;
}

export function useRoutePreview(
  routeBetween: (from: RoomId, to: RoomId) => Promise<RoutePages>,
  here: RoomId | null
): RoutePreview {
  const [from, setFrom] = useState<PickedRoom | null>(null);
  const [to, setTo] = useState<PickedRoom | null>(null);
  const [routed, setRouted] = useState(false);
  const [legs, setLegs] = useState<RoutePage[]>([]);
  const [leg, setLeg] = useState(0);
  const [refused, setRefused] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const hereRef = useRef(here);
  hereRef.current = here;
  /*
   * A plan refused for want of a start waits for the room to be known, then
   * asks again. Nothing else replans on the room: a hang-up keeps the preview.
   */
  const [retry, setRetry] = useState(0);
  const waiting = useRef(false);
  const placed = here !== null;
  useEffect(() => {
    if (!placed || !waiting.current) return;
    waiting.current = false;
    setRetry((count) => count + 1);
  }, [placed]);

  useEffect(() => {
    setLegs([]);
    setLeg(0);
    setRefused(null);
    waiting.current = false;
    if (to === null || !routed) return;
    const start = from?.id ?? hereRef.current;
    waiting.current = start === null;
    if (start === null) {
      setRefused(t('cards.map.preview.noStart'));
      return;
    }
    let live = true;
    setPlanning(true);
    void routeBetween(start, to.id)
      .then(({ route, legs: pages }) => {
        if (!live) return;
        setLegs(pages);
        setRefused(route.blocked ? (route.reason ?? t('cards.map.preview.noRoute')) : null);
      })
      .catch((error) => {
        if (live) setRefused(errorMessage(error));
      })
      .finally(() => {
        if (live) setPlanning(false);
      });
    return () => {
      live = false;
      setPlanning(false);
    };
  }, [from, to, routed, routeBetween, retry]);

  const page = useCallback(
    (index: number) => setLeg(Math.max(0, Math.min(legs.length - 1, index))),
    [legs.length]
  );
  const unroute = useCallback(() => {
    setFrom(null);
    setRouted(false);
  }, []);
  const find = useCallback(
    (room: PickedRoom | null) => {
      setTo(room);
      unroute();
    },
    [unroute]
  );
  const routeFrom = useCallback((start: PickedRoom | null) => {
    setFrom(start);
    setRouted(true);
  }, []);
  const clear = useCallback(() => find(null), [find]);

  const shown = Math.min(leg, Math.max(0, legs.length - 1));
  return useMemo(
    () => ({
      to,
      routed,
      from,
      find,
      routeFrom,
      unroute,
      legs,
      leg: shown,
      page,
      refused,
      planning,
      clear
    }),
    [to, routed, from, find, routeFrom, unroute, legs, shown, page, refused, planning, clear]
  );
}
