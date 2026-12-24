/**
 * The route panel's map: the whole way, start to end, in boxes read left to
 * right (Ray, 2026-12-24, from the mockup), or the whole lap of a loop with
 * the walk to it. Previous and Next go a window at a time, each page starting
 * on the box the last one cut off; a drag and the wheel work as on every map.
 * See `mudengine-ui` › `parts/map.md` › *The route panel's map*.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import Icon from './Icon';
import { MapLegend } from './MapPlan';
import RouteBoxLines from './RouteBoxLines';
import RouteBoxView from './RouteBoxView';
import { useBoxSize } from '../hooks/useBoxSize';
import { useMapHand } from '../hooks/useMapHand';
import { useMapStyle } from '../hooks/useMapStyle';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { MapView, Point, RoomMarks } from '../lib/mapView';
import { stepWords } from '../lib/stepWords';
import {
  BOX,
  carriedAlong,
  fitBoxes,
  layBoxes,
  pageOfStep,
  pagesAlong,
  stepAt,
  type BoxPlan,
  type Strip
} from '../lib/routeBoxes';
import { tuning } from '../lib/tuning';
import { DEFAULT_MAP_LEGEND, MAP_CELL, type MapAway } from '@shared/map';
import type { LoopLap } from '@shared/movement';
import type { RouteBox } from '@shared/routeBoxes';
import type { RoomId, RouteStep } from '@shared/world';

export interface RouteMapProps {
  boxes: readonly RouteBox[];
  /** The steps of the way the boxes hold: for a loop, those to it and then the lap's. */
  steps: readonly RouteStep[];
  /** The loop whose lap is drawn, and how many steps lead to it; null for a route. */
  lap: { of: LoopLap; walkIn: number } | null;
  /** What every map draws on its rooms (`useRoomMarks`). */
  rooms: RoomMarks;
  /** A look up or down a room's stairs, answered by the panel's map of that room. */
  onLook(away: MapAway): void;
  onPeek?: (room: RoomId, at: SVGGElement, settled: boolean) => void;
  onPeekEnd?: () => void;
  /** Whether the map has the whole panel, and the press that gives or takes it. */
  full: boolean;
  onFull(full: boolean): void;
}

/** Where the eye is on the strip of one plan: the window's left and top, and the size of a room. */
interface Eye {
  plan: BoxPlan;
  scale: number;
  x: number;
  y: number;
}

function RouteMap({
  boxes,
  steps,
  lap,
  rooms,
  onLook,
  onPeek,
  onPeekEnd,
  full,
  onFull
}: RouteMapProps) {
  const style = useMapStyle();
  const box = useRef<HTMLDivElement>(null);
  const size = useBoxSize(box);
  const {
    mapRoomPixelsFloor: floor,
    mapRoomPixelsNear: most,
    routeMapRoomPixels,
    routeMapLapRoomPixels,
    routeMapUsualPixels: usual,
    routeMapMargin: margin
  } = tuning();
  const least = lap === null ? routeMapRoomPixels : routeMapLapRoomPixels;
  const plan = useMemo(
    () =>
      size.width === 0 || size.height === 0
        ? null
        : fitBoxes(
            boxes,
            steps,
            { width: size.width - BOX.edge * 2, height: size.height },
            { least, usual, most, margin }
          ),
    [boxes, steps, size, least, usual, most, margin]
  );

  const [moved, setMoved] = useState<Eye | null>(null);
  /* How far into the way the window's left is, so a resized window stays on that part of the way. */
  const [at, setAt] = useState(0);
  const [gliding, setGliding] = useState(false);
  const eye = moved !== null && moved.plan === plan ? moved : null;
  const scale = eye?.scale ?? plan?.scale ?? least;
  /* Zoomed in, the strip is as much taller as the rooms are larger. */
  const laid = useCallback(
    (of: BoxPlan, perRoom: number) =>
      layBoxes(of.boxes, perRoom, of.margin, size.height * Math.max(1, perRoom / of.scale)),
    [size.height]
  );
  const strip = useMemo(() => (plan === null ? null : laid(plan, scale)), [plan, scale, laid]);
  const pages = useMemo(
    () => (strip === null ? [0] : pagesAlong(strip, size.width)),
    [strip, size.width]
  );
  const x = eye?.x ?? (strip === null ? 0 : pages[pageOfStep(strip, pages, at)]!);
  const y = eye?.y ?? 0;
  // Half a pixel of a drag is still the page it started on.
  const page = Math.max(
    0,
    pages.findLastIndex((start) => start <= x + 1)
  );

  const go = useCallback(
    (index: number): void => {
      const to = pages[index];
      if (plan === null || strip === null || to === undefined) return;
      setAt(index === 0 ? 0 : stepAt(strip, to + BOX.edge));
      setGliding(true);
      setMoved({ plan, scale, x: to, y: 0 });
    },
    [pages, plan, strip, scale]
  );
  const next = useCallback((): void => go(page + 1), [go, page]);
  // Part of the way into a page, back is to where it starts.
  const back = useCallback(
    (): void => go(x > pages[page]! + 1 ? page : page - 1),
    [go, x, pages, page]
  );

  /*
   * Page Up and Page Down go along the way from anywhere in the panel. Read at
   * the window, not through `useHotkeys`: the caret stays in the room field,
   * which owns bare keys there and has no use for these two.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'PageDown' && event.key !== 'PageUp') return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'PageDown') next();
      else back();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [next, back]);

  /*
   * The hand, in the units every map's is: the window's middle, in map units.
   * The strip's headings and gaps keep their size as the rooms grow, so a zoom
   * finds the same place in the same box (`carriedAlong`).
   */
  const units = MAP_CELL / scale;
  const view: MapView = {
    perRoom: scale,
    pan: { x: (x + size.width / 2) * units, y: (y + size.height / 2) * units }
  };
  const move = (to: Strip, x: number, y: number): void => {
    if (plan === null) return;
    setAt(stepAt(to, x + BOX.edge));
    setMoved({ plan, scale: to.scale, x, y });
  };
  const onPan = (pan: MapView['pan']): void => {
    if (strip === null) return;
    move(strip, pan.x / units - size.width / 2, pan.y / units - size.height / 2);
  };
  const onZoom = (perRoom: number, about: Point): void => {
    if (plan === null || strip === null) return;
    const to = laid(plan, perRoom);
    move(
      to,
      carriedAlong(strip, to, x + about.x) - about.x,
      ((y + about.y) / strip.height) * to.height - about.y
    );
  };
  const { panning, handlers } = useMapHand(box, {
    view,
    bounds: { min: floor, max: most },
    extent: {
      minX: 0,
      maxX: ((strip?.width ?? 0) + size.width) * units,
      minY: 0,
      maxY: (strip?.height ?? 0) * units
    },
    drawn: strip !== null,
    onPan,
    onZoom,
    onTouch: () => setGliding(false)
  });

  const whole = useMemo(
    () =>
      strip?.boxes.flatMap((each, index) =>
        each.x >= x - 1 && each.x + each.width <= x + size.width + 1 ? [index + 1] : []
      ) ?? [],
    [strip, x, size.width]
  );
  const count = strip?.boxes.length ?? 0;
  const lapSteps = steps.length - (lap?.walkIn ?? 0);
  return (
    <>
      <div className="route-map-bar">
        <span className="route-map-says">
          <strong>
            {lap === null
              ? stepWords(steps.length)
              : lap.of.bounce
                ? t('cards.route.map.oneWay', { steps: stepWords(lapSteps) })
                : t('cards.route.map.lap', { steps: stepWords(lapSteps) })}
          </strong>
          {count > 1 && <span>{t('cards.route.map.inBoxes', { count })}</span>}
          {lap !== null && lap.walkIn > 0 && (
            <span>{t('cards.route.map.walkIn', { steps: stepWords(lap.walkIn) })}</span>
          )}
          {lap !== null && lap.of.broken !== null && (
            <span className="chip warn">
              {t('cards.route.map.lapBroken', {
                place: lap.of.broken.place,
                reason: lap.of.broken.reason
              })}
            </span>
          )}
        </span>
        {pages.length > 1 && whole.length > 0 && (
          <span>
            {whole.length === 1
              ? t('cards.route.map.boxShown', { place: whole[0]!, count })
              : t('cards.route.map.boxesShown', { from: whole[0]!, to: whole.at(-1)!, count })}
          </span>
        )}
        <button
          className="quiet route-map-back"
          disabled={page === 0 && x <= pages[0]! + 1}
          onClick={back}
          onMouseDown={keepFocus}
          title={t('cards.route.map.previousTooltip')}
          type="button"
        >
          <Icon name="previous" />
          {t('cards.route.map.previous')}
        </button>
        <span className="route-map-page">
          {t('cards.route.map.page', { page: page + 1, count: pages.length })}
        </span>
        <button
          className="quiet route-map-next"
          disabled={page >= pages.length - 1}
          onClick={next}
          onMouseDown={keepFocus}
          title={t('cards.route.map.nextTooltip')}
          type="button"
        >
          {t('cards.route.map.next')}
          <Icon name="next" />
        </button>
        <button
          aria-label={full ? t('cards.route.map.reduce') : t('cards.route.map.enlarge')}
          aria-pressed={full}
          className="quiet builder-key route-map-full"
          onClick={() => onFull(!full)}
          onMouseDown={keepFocus}
          title={full ? t('cards.route.map.reduce') : t('cards.route.map.enlarge')}
          type="button"
        >
          <Icon name={full ? 'reduce' : 'enlarge'} />
        </button>
      </div>
      <div className="map-box" data-legend={DEFAULT_MAP_LEGEND}>
        <div
          className="map-view"
          data-panning={panning ? 'true' : undefined}
          onMouseDown={keepFocus}
          ref={box}
          {...handlers}
        >
          {strip !== null && (
            <div
              className="route-strip"
              data-gliding={gliding ? 'true' : undefined}
              style={{
                height: strip.height,
                transform: `translate(${-x}px, ${-y}px)`,
                width: strip.width
              }}
            >
              {strip.boxes.map((placed, index) => (
                <RouteBoxView
                  key={index}
                  onLook={onLook}
                  onPeek={onPeek}
                  onPeekEnd={onPeekEnd}
                  place={index + 1}
                  placed={placed}
                  rooms={rooms}
                  style={style}
                  you={steps[0]?.from ?? null}
                />
              ))}
              <RouteBoxLines
                lap={lap === null ? null : { stops: lap.of.stops, walkIn: lap.walkIn }}
                steps={steps}
                strip={strip}
              />
            </div>
          )}
        </div>
        <MapLegend layout={DEFAULT_MAP_LEGEND} style={style} />
      </div>
    </>
  );
}

export default memo(RouteMap);
