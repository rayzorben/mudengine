/**
 * The portrait viewer's zoom and pan (`lib/portraitZoom.ts`): the wheel zooms
 * about the pointer, a drag moves a zoomed picture, a double click goes to the
 * face and back, + − 0 and the bar's buttons step. The stage is a node held in
 * state, so the wheel is heard from whenever the picture is drawn, including
 * a lightbox opened before it was. Sizes are measured when a gesture happens,
 * never in a render.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject
} from 'react';

import {
  WHOLE,
  canZoom,
  dragged,
  fitted,
  stepZoom,
  toggledAt,
  within,
  zoomedAt,
  type Offset,
  type PortraitView,
  type Size
} from '../lib/portraitZoom';
import { viewOf } from '../lib/dom';
import { wheelFactor } from '../lib/mapView';
import { tuning } from '../lib/tuning';

/** What the bar's buttons call. */
export interface PortraitZoomSteps {
  view: PortraitView;
  can(by: 1 | -1): boolean;
  step(by: 1 | -1): void;
  whole(): void;
}

/** What the picture's box calls. */
export interface PortraitZoomGestures {
  view: PortraitView;
  onPointerDown(event: PointerEvent<HTMLElement>): void;
  onPointerMove(event: PointerEvent<HTMLElement>): void;
  onPointerUp(event: PointerEvent<HTMLElement>): void;
  onDoubleClick(event: MouseEvent<HTMLElement>): void;
}

export interface PortraitZoom extends PortraitZoomSteps, PortraitZoomGestures {
  /** Takes + − 0 for the viewer's dialog; true when the key was one of them. */
  onKey(event: KeyboardEvent): boolean;
}

interface Measured {
  box: Size;
  picture: Size;
  /** The box's centre in the window. */
  centre: Offset;
}

function measure(stage: HTMLElement | null, picture: HTMLImageElement | null): Measured | null {
  if (stage === null) return null;
  const rect = stage.getBoundingClientRect();
  const box = { width: rect.width, height: rect.height };
  const natural =
    picture === null ? box : { width: picture.naturalWidth, height: picture.naturalHeight };
  return {
    box,
    picture: fitted(natural, box),
    centre: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  };
}

const offsetIn = (m: Measured, clientX: number, clientY: number): Offset => ({
  x: clientX - m.centre.x,
  y: clientY - m.centre.y
});

export function usePortraitZoom(
  stage: HTMLElement | null,
  picture: RefObject<HTMLImageElement>,
  src: string | null
): PortraitZoom {
  const [view, setView] = useState<PortraitView>(WHOLE);
  const drag = useRef<{ from: Offset; start: PortraitView; id: number } | null>(null);

  // A new drawing starts whole.
  useEffect(() => setView(WHOLE), [src]);

  const zoomBy = useCallback(
    (factor: number, at: (m: Measured) => Offset) => {
      const m = measure(stage, picture.current);
      if (m === null) return;
      // A zoom mid-drag ends the drag, which was stated from the old scale.
      drag.current = null;
      stage?.toggleAttribute('data-dragging', false);
      setView((now) => zoomedAt(now, at(m), factor, tuning().portraitZoomMost, m.box, m.picture));
    },
    [stage, picture]
  );

  // React's wheel listener is passive, and the wheel must not scroll what is behind.
  useEffect(() => {
    if (stage === null) return undefined;
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      zoomBy(wheelFactor(event.deltaY, tuning().portraitZoomStepPercent), (m) =>
        offsetIn(m, event.clientX, event.clientY)
      );
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [stage, zoomBy]);

  // A resized window keeps the picture's edges where they can be.
  useEffect(() => {
    const onResize = (): void => {
      const m = measure(stage, picture.current);
      if (m !== null) setView((now) => within(now, m.box, m.picture));
    };
    // The window the stage is drawn in, which may be the game view's own.
    const view = viewOf(stage);
    view.addEventListener('resize', onResize);
    return () => view.removeEventListener('resize', onResize);
  }, [stage, picture]);

  const step = useCallback(
    (by: 1 | -1) => zoomBy(stepZoom(by, tuning().portraitZoomStepPercent), () => ({ x: 0, y: 0 })),
    [zoomBy]
  );
  const whole = useCallback(() => {
    drag.current = null;
    setView(WHOLE);
  }, []);

  const onKey = (event: KeyboardEvent): boolean => {
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    if (event.key === '+' || event.key === '=') step(1);
    else if (event.key === '-' || event.key === '_') step(-1);
    else if (event.key === '0') whole();
    else return false;
    return true;
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || view.scale === 1) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      from: { x: event.clientX, y: event.clientY },
      start: view,
      id: event.pointerId
    };
    event.currentTarget.toggleAttribute('data-dragging', true);
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>): void => {
    const held = drag.current;
    if (held === null || held.id !== event.pointerId) return;
    const m = measure(stage, picture.current);
    if (m === null) return;
    setView(
      dragged(
        held.start,
        event.clientX - held.from.x,
        event.clientY - held.from.y,
        m.box,
        m.picture
      )
    );
  };
  const onPointerUp = (event: PointerEvent<HTMLElement>): void => {
    event.currentTarget.toggleAttribute('data-dragging', false);
    if (drag.current?.id === event.pointerId) drag.current = null;
  };
  const onDoubleClick = (event: MouseEvent<HTMLElement>): void => {
    const m = measure(stage, picture.current);
    if (m === null) return;
    const at = offsetIn(m, event.clientX, event.clientY);
    setView((now) => toggledAt(now, at, tuning().portraitCloseUp, m.box, m.picture));
  };

  return {
    view,
    can: (by) => canZoom(view, by, tuning().portraitZoomMost),
    step,
    whole,
    onKey,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onDoubleClick
  };
}
