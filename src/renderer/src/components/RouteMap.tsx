/**
 * The route panel's map: the whole way on one picture, start to end, and a
 * pager that takes the reader along it (Ray, 2026-12-23). Each page holds as
 * much of the way as the box shows at a readable size (`framesOf`), so the
 * larger the box the fewer the pages. *Whole route* shows all of it at once,
 * and the wheel and a drag work as on every map until the next page. See
 * `mudengine-ui` › `parts/map.md` › *The route panel's map*.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import Icon from './Icon';
import LegPager from './LegPager';
import { MapLegend } from './MapPlan';
import SheetPicture from './SheetPicture';
import { useBoxSize } from '../hooks/useBoxSize';
import { useMapHand } from '../hooks/useMapHand';
import { useMapStyle } from '../hooks/useMapStyle';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { viewBoxFor, within, type MapView, type RoomMarks } from '../lib/mapView';
import { framesOf, wholeView } from '../lib/routeFrames';
import { layoutSheet } from '../lib/routeSheet';
import { tuning } from '../lib/tuning';
import { DEFAULT_MAP_LEGEND, MAP_CELL, type MapAway } from '@shared/map';
import type { RouteLeg, RouteSheet } from '@shared/routeLegs';
import type { RoomId, RouteStep } from '@shared/world';

export interface RouteMapProps {
  sheet: RouteSheet;
  /** The steps of the way the sheet draws. */
  steps: readonly RouteStep[];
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

/** The end ring's least radius, in room radii: past a tile's corner (1.41) and the stop ring on it. */
const CLEAR_OF_ROOM = 1.8;

/** The sheet's own origin: a view here is stated in the sheet's units. */
const ORIGIN = { x: 0, y: 0 } as const;

function RouteMap({ sheet, steps, rooms, onLook, onPeek, onPeekEnd, full, onFull }: RouteMapProps) {
  const style = useMapStyle();
  const box = useRef<HTMLDivElement>(null);
  const size = useBoxSize(box);
  const {
    mapTrailBands,
    mapRoomPixelsFloor: floor,
    mapRoomPixelsSparse: most,
    mapRoomPixelsNear: near,
    routeMapRoomPixels: least,
    routeMapEndPixels: ring
  } = tuning();
  const layout = useMemo(
    () =>
      layoutSheet(
        sheet,
        steps.slice(-1).map((step) => step.to),
        mapTrailBands,
        true
      ),
    [sheet, steps, mapTrailBands]
  );
  const frames = useMemo(
    () => framesOf(layout.way, steps, size, { least, most }),
    [layout, steps, size, least, most]
  );
  const wide = useMemo(() => wholeView(layout.way, size, most), [layout, size, most]);

  /* The point of the way the page on screen starts on, so a resized box stays on that part of the way. */
  const [at, setAt] = useState(0);
  const [whole, setWhole] = useState(false);
  const shown = Math.max(
    0,
    frames.findLastIndex((frame) => frame.start <= at)
  );
  const fitted = whole ? wide : (frames[shown]?.view ?? null);
  /* Where the hand took the view, until a new page, *Whole route* or a new size fits it again. */
  const [moved, setMoved] = useState<{ from: MapView; view: MapView } | null>(null);
  const view = moved !== null && moved.from === fitted ? moved.view : fitted;

  const page = useCallback(
    (index: number): void => {
      const to = frames[Math.max(0, Math.min(frames.length - 1, index))];
      if (to === undefined) return;
      setAt(to.start);
      setWhole(false);
      setMoved(null);
    },
    [frames]
  );
  const showWhole = useCallback((): void => {
    setWhole((on) => !on);
    setMoved(null);
  }, []);

  /*
   * Page Up and Page Down go along the way from anywhere in the panel. Read at
   * the window, not through `useHotkeys`: the caret stays in the room field,
   * which owns bare keys there and has no use for these two.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const by = event.key === 'PageDown' ? 1 : event.key === 'PageUp' ? -1 : 0;
      if (by === 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      page(shown + by);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [page, shown]);

  /* All of the way, for the pager while it is all on screen. */
  const all = useMemo<readonly RouteLeg[]>(
    () => [{ rooms: [], steps: [...steps], jump: null, entry: null }],
    [steps]
  );
  const last = layout.way.at(-1);
  // The ring keeps its size on screen, and never closes on the room inside it.
  const end =
    view === null || last === undefined
      ? null
      : {
          x: last.x,
          y: last.y,
          r: Math.max((ring * MAP_CELL) / view.perRoom, tuning().mapRoomRadius * CLEAR_OF_ROOM)
        };

  const { x, y, width, height } = layout.box;
  const extent = useMemo(
    () => ({ minX: x, maxX: x + width, minY: y, maxY: y + height }),
    [x, y, width, height]
  );
  const bounds = useMemo(
    () => ({ min: Math.min(floor, wide?.perRoom ?? floor), max: Math.max(most, near) }),
    [floor, wide, most, near]
  );
  const move = useCallback(
    (part: Partial<MapView>): void =>
      setMoved((current) => {
        if (fitted === null) return null;
        const base = current?.from === fitted ? current.view : fitted;
        return { from: fitted, view: within({ ...base, ...part }, extent) };
      }),
    [fitted, extent]
  );
  const { panning, handlers } = useMapHand(box, {
    view: view ?? { perRoom: least, pan: ORIGIN },
    bounds,
    extent,
    drawn: view !== null,
    onPan: useCallback((pan: MapView['pan']) => move({ pan }), [move]),
    onZoom: useCallback((perRoom: number) => move({ perRoom }), [move]),
    onTouch: NOTHING
  });

  return (
    <>
      <div className="map-finder">
        {frames.length > 0 && (
          <LegPager
            at={whole ? 0 : shown}
            close={null}
            destination={steps.at(-1)?.name ?? ''}
            first={0}
            legs={whole ? all : frames}
            page={page}
          >
            {frames.length > 1 && (
              <button
                aria-pressed={whole}
                className="chip pick route-map-whole"
                onClick={showWhole}
                onMouseDown={keepFocus}
                title={t('cards.route.map.wholeTooltip')}
                type="button"
              >
                <Icon name="route" />
                {t('cards.route.map.whole')}
              </button>
            )}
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
          </LegPager>
        )}
      </div>
      <div className="map-box" data-legend={DEFAULT_MAP_LEGEND}>
        <div
          className="map-view"
          data-page={shown}
          data-panning={panning ? 'true' : undefined}
          data-whole={whole ? 'true' : undefined}
          onMouseDown={keepFocus}
          ref={box}
          {...handlers}
        >
          {view !== null && (
            <SheetPicture
              end={end}
              layout={layout}
              onLook={onLook}
              onPeek={onPeek}
              onPeekEnd={onPeekEnd}
              rooms={rooms}
              style={style}
              viewBox={viewBoxFor(view, size, ORIGIN)}
              you={steps[0]?.from ?? null}
            />
          )}
        </div>
        <MapLegend layout={DEFAULT_MAP_LEGEND} style={style} />
      </div>
    </>
  );
}

/** The view keeps what it was moved from, so a touch alone changes nothing. */
const NOTHING = (): void => undefined;

export default memo(RouteMap);
