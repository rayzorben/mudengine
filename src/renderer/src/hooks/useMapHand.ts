/**
 * The hand on a map: the wheel zooms about the pointer and a drag on the
 * background pans. Every map that moves takes it from here (`MapView`, the
 * route panel's `RouteMap`), so a wheel does one thing everywhere. Where the
 * view is kept is the surface's.
 *
 * The wheel is claimed with a native, non-passive listener, because React's
 * own is passive and `preventDefault` there is a warning rather than a
 * refusal — and a wheel over the rail's map that also scrolled the rail would
 * zoom the picture out from under the card. Over a picture with nothing on it
 * the wheel is not claimed at all: a dead patch of rail is worse than a map
 * that scrolls with it.
 */
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react';

import {
  dragged,
  wheelFactor,
  within,
  zoomedAt,
  type Extent,
  type MapView,
  type Point
} from '../lib/mapView';
import { tuning } from '../lib/tuning';

export interface MapHandOptions {
  /** What is drawn now: the zoom inside its bounds, the pan inside the drawing. */
  view: MapView;
  bounds: { min: number; max: number };
  extent: Extent;
  /** Whether there is a picture to move. */
  drawn: boolean;
  onPan(pan: MapView['pan']): void;
  /** The wheel's new zoom, about `at`, in pixels from the box's corner. Called after `onPan`. */
  onZoom(perRoom: number, at: Point): void;
  /** The hand took the view over: called before the first move of each gesture. */
  onTouch(): void;
}

export interface MapHand {
  panning: boolean;
  handlers: {
    onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
    onPointerMove(event: ReactPointerEvent<HTMLDivElement>): void;
    onPointerUp(event: ReactPointerEvent<HTMLDivElement>): void;
    onPointerCancel(event: ReactPointerEvent<HTMLDivElement>): void;
  };
}

export function useMapHand(
  box: RefObject<HTMLDivElement | null>,
  options: MapHandOptions
): MapHand {
  const { view, extent, drawn, onPan, onTouch } = options;
  const [panning, setPanning] = useState(false);

  /*
   * The wheel, read off refs: the listener is registered once, and what it
   * needs — the view, its bounds, the drawing's extent, where to report —
   * moves under it.
   */
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    const node = box.current;
    if (node === null) return;
    const onWheel = (event: WheelEvent): void => {
      const current = latest.current;
      if (!current.drawn) return;
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const next = zoomedAt(
        current.view,
        { width: rect.width, height: rect.height },
        at,
        wheelFactor(event.deltaY, tuning().mapZoomStepPercent),
        current.bounds
      );
      if (next === current.view) return;
      current.onTouch();
      const kept = within(next, current.extent);
      // Both in one event, so React commits them together: the pan alone at
      // the old zoom would draw one frame with the pointer's room elsewhere.
      current.onPan(kept.pan);
      current.onZoom(kept.perRoom, at);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [box]);

  /*
   * The drag. Begun on the background only — a room or a way out is a
   * control with a click of its own — and stated from where it began, so a
   * long drag cannot drift. Captured, so a hand that leaves the box mid-drag
   * keeps dragging, and released on the way out whatever happens.
   */
  const drag = useRef<{
    pointer: number;
    x: number;
    y: number;
    from: MapView;
    live: boolean;
  } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !drawn) return;
    const target = event.target as Element;
    if (target.closest('.map-room, .map-away, .map-back') !== null) return;
    // The caret stays in the console. Cancelling the press stops the
    // selection a drag would otherwise sweep; `keepFocus` on the mouse event
    // below stops the focus move, whichever of the two the browser hangs it
    // on.
    event.preventDefault();
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: view,
      live: false
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A pointer already gone — released between the press and this line,
      // or an event with no live pointer behind it — cannot be captured, and
      // the drag then simply ends where the box does.
    }
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const at = drag.current;
    if (at === null || event.pointerId !== at.pointer) return;
    const dx = event.clientX - at.x;
    const dy = event.clientY - at.y;
    // A press that has not travelled is a click on nothing, not a pan.
    if (!at.live) {
      const slop = tuning().dragSlop;
      if (Math.abs(dx) <= slop && Math.abs(dy) <= slop) return;
      at.live = true;
      onTouch();
      setPanning(true);
    }
    onPan(within(dragged(at.from, dx, dy), extent).pan);
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const at = drag.current;
    if (at === null || event.pointerId !== at.pointer) return;
    drag.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return {
    panning,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd
    }
  };
}
