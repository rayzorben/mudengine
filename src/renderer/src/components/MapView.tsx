/**
 * A window on the realm: the neighbourhood around a room, fetched for what
 * the window can see, zoomed by the wheel and dragged by the hand, with the
 * legend under it.
 *
 * The Map card and the loop builder each carried their own copy of this —
 * measure the box, turn the size into a radius, fetch, drop a late answer —
 * and each zoomed differently, which is two maps that had begun to disagree
 * about what a wheel does. This is the one place the map is *looked at*;
 * what is drawn on it stays `MapPlan`'s, and what a click on a room means
 * stays the card's.
 *
 * **Every surface that draws a map draws this one** (2026-09-14): the card,
 * the loop builder, and the route panel's picture of where a route ends,
 * which until then drew `MapPlan` on its own, fitted, with no wheel, no pan,
 * no legend and — the report that started it — no quick view under the
 * pointer. A surface hands in what is *its* (where the eye starts, what marks
 * are on the rooms, what a click means) and nothing about how a map behaves.
 *
 * The legend belongs here for the same reason: it is the key to what this
 * component draws, so a map drawn without one was a picture with a private
 * vocabulary. Which keys it lists follows the marks — a builder's rings are
 * keyed on a builder's map and nowhere else, because a key to a mark the
 * picture never makes is a key to nothing.
 *
 * Five decisions:
 *
 * - **Zoom is pixels per room, and a wheel keeps the room under the pointer
 *   under the pointer** (`zoomedAt`). The picture used to be fitted — zooming
 *   out meant fetching a wider neighbourhood and scaling it down — and a
 *   fitted picture cannot zoom about a point, because there is nothing to
 *   pan. The zoom is the card's to hold (the Map card keeps it as its density
 *   setting; the builder opens at the densest end), so it arrives as a prop.
 * - **The wheel zooms out to `mapRoomPixelsFloor`** (user, 2026-10-14),
 *   past the slider's dense end, and in to `mapRoomPixelsNear`, past its
 *   sparse end (user, 2026-12-06). Below the dense end the picture is
 *   `plain` (`detailAt`): plain shapes, the `you` ring and the route line,
 *   and the legend says the marks are hidden.
 * - **A drag on nothing pans.** A room and a way out keep their clicks; the
 *   background between them takes the hand. Told apart at the press by what
 *   was pressed, not by movement afterwards: a drag that began on a room and
 *   suppressed its click on the way would be a room that sometimes does not
 *   pick, and `dragSlop` is what separates a click on nothing from a pan.
 * - **The window decides the fetch, and the pan is kept on the region**
 *   (todo 130). Main places the whole flat region and sends the cells of
 *   the rectangle asked for (`windowForView`: the window plus
 *   `mapWindowMargin` each way), with the region's extent; a pan or zoom
 *   asks again only once the window leaves that rectangle's inner half
 *   (`stillCovers`). The pan stops at the region's edge (`within`), applied
 *   to the view that is drawn. Rooms keep their places across fetches round
 *   one centre, since the placement is the same.
 * - **A new centre is a new view.** Every pick, every step the character
 *   takes and every room found recentre the picture and drop the pan, because
 *   the centre changing is the card saying *look here*. The zoom stays.
 * - **Up and down are a way of looking** (2026-09-27). The chevrons beside a
 *   room recentre the picture on the room the stairs land in, keyed on the
 *   centre the surface handed in, so the character's next step brings the
 *   eye home the way any new centre does, and *Back to* brings it home
 *   sooner. A surface whose centre is its own state (the builder) passes its
 *   own `onLook`.
 *
 * The wheel is claimed with a native, non-passive listener, because React's
 * own is passive and `preventDefault` there is a warning rather than a
 * refusal — and a wheel over the rail's map that also scrolled the rail would
 * zoom the picture out from under the card. Over a picture with nothing on it
 * the wheel is not claimed at all: a dead patch of rail is worse than a map
 * that scrolls with it.
 */
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from 'react';

import MapPlan, { MapLegend, type MapPlanProps } from './MapPlan';
import { useMapStyle } from '../hooks/useMapStyle';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import {
  detailAt,
  dragged,
  extentOf,
  fittedTo,
  NO_PAN,
  stillCovers,
  wheelFactor,
  windowForView,
  within,
  zoomedAt,
  type Box,
  type FitKeep,
  type MapView as View
} from '../lib/mapView';
import { tuning } from '../lib/tuning';
import {
  DEFAULT_MAP_LEGEND,
  EMPTY_MAP,
  type LocalMap,
  type MapAway,
  type MapLegendLayout,
  type MapLoader,
  type MapWindow
} from '@shared/map';
import { errorMessage } from '@shared/values';
import { asRoomReference, type RoomId } from '@shared/world';

export interface MapViewProps extends Omit<
  MapPlanProps,
  'map' | 'viewport' | 'onLook' | 'detail' | 'style'
> {
  /** The room the neighbourhood is fetched around. Null draws `empty`. */
  centre: RoomId | null;
  load: MapLoader;
  /** Pixels one room gets. Held by the card — see the header. */
  zoom: number;
  /**
   * The wheel asked for a new zoom, already kept within the bounds; the pan
   * that keeps the pointer's room still is applied in the same event.
   */
  onZoom(perRoom: number): void;
  /** Each neighbourhood as it arrives, for the card's badge. */
  onLoaded?(map: LocalMap): void;
  /** What to show with nothing to draw — no centre, or no realm data for it. */
  empty: ReactNode;
  /** Which map this is, for the console line a failed fetch writes. */
  name: string;
  /**
   * A way up or down was pressed, on a surface whose centre is its own
   * state. Absent, this view recentres itself; see the header.
   */
  onLook?: (away: MapAway) => void;
  /**
   * Rooms the window takes itself out to hold, panned to their middle: the
   * route preview's leg. Refitted as a wider fetch places more of them, only
   * ever further out, until the wheel or a drag takes the view over. Keyed
   * on identity, so a new set is a new fit.
   */
  fit?: ReadonlySet<RoomId> | null;
  /** What the fit gives up when the widest zoom cannot hold it (`FitKeep`). */
  fitKeep?: FitKeep;
  /**
   * Bumped to bring the eye back to the centre when the centre itself has
   * not changed: the Map card's locate button, after a pan or a look.
   */
  home?: number;
  /** Where the key is drawn: the Map card's setting, else the shipped answer. */
  legend?: MapLegendLayout;
  /**
   * The hand moved the eye: a pan, the wheel, or a look up or down. The Map
   * card holds the picture where it was put until it is let go (user,
   * 2026-12-06); a surface that does not hold passes none.
   */
  onUse?: () => void;
}

/** The fit in progress: which rooms, and the zoom it has reached. */
interface Fitting {
  rooms: ReadonlySet<RoomId> | null;
  perRoom: number;
}

/**
 * Where the eye went by a way up or down, and the centre it left: a looked-at
 * room counts only while the surface still hands in `from`, so a new centre
 * drops it without an effect noticing a frame late.
 */
interface Looked {
  from: RoomId | null;
  /** The surface's `home` when the look began; a new one drops it. */
  home: number;
  at: RoomId;
  /** The room *Back to* names: the surface's centre, as the first look found it. */
  homeName: string | null;
}

const NO_BOX: Box = { width: 0, height: 0 };

function MapView({
  centre: handed,
  load,
  zoom,
  onZoom,
  onLoaded,
  empty,
  name,
  onLook,
  fit = null,
  fitKeep = 'all',
  home = 0,
  legend = DEFAULT_MAP_LEGEND,
  onUse,
  ...picture
}: MapViewProps) {
  const style = useMapStyle();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Box>(NO_BOX);
  const [map, setMap] = useState<LocalMap>(EMPTY_MAP);
  const [looked, setLooked] = useState<Looked | null>(null);
  // A look left behind is dropped once the surface moves on, so walking out
  // of the room and back in does not bring it back.
  if (looked !== null && (looked.from !== handed || looked.home !== home)) setLooked(null);
  const looking = looked !== null && looked.from === handed && looked.home === home;
  /* The room the picture is drawn around: the surface's, or where the eye went. */
  const centre = looking ? looked.at : handed;
  const look = useCallback(
    (away: MapAway): void =>
      setLooked((current) =>
        // Stairs back down to where the eye started are the way home.
        away.to === handed
          ? null
          : {
              from: handed,
              home,
              at: away.to,
              homeName:
                current !== null && current.from === handed
                  ? current.homeName
                  : (map.cells.find((cell) => cell.id === handed)?.name ?? null)
            }
      ),
    [handed, home, map]
  );
  const goHome = useCallback((): void => setLooked(null), []);
  const used = useRef(onUse);
  used.current = onUse;
  // Looking up or down is the hand on the map too.
  const lookAndUse = useCallback(
    (away: MapAway): void => {
      used.current?.();
      look(away);
    },
    [look]
  );
  /*
   * The pan, keyed on the centre it was made from: a new centre reads as no
   * pan without an effect having to notice and reset it a frame late, which
   * would draw one frame of the new neighbourhood through the old eye.
   */
  const [panned, setPanned] = useState<{ centre: RoomId | null; home: number; pan: View['pan'] }>({
    centre,
    home,
    pan: NO_PAN
  });
  const pan = panned.centre === centre && panned.home === home ? panned.pan : NO_PAN;
  const setPan = useCallback(
    (next: View['pan']) => setPanned({ centre, home, pan: next }),
    [centre, home]
  );
  const extent = useMemo(() => extentOf(map.extent), [map]);
  const {
    mapRoomPixelsFloor,
    mapRoomPixelsDense,
    mapRoomPixelsSparse,
    mapRoomPixelsNear,
    mapWindowMargin,
    mapUnmeasuredReach
  } = tuning();
  // Never nearer than the slider's sparse end, so a figure tuned under it leaves the slider whole.
  const bounds = useMemo(
    () => ({ min: mapRoomPixelsFloor, max: Math.max(mapRoomPixelsSparse, mapRoomPixelsNear) }),
    [mapRoomPixelsFloor, mapRoomPixelsSparse, mapRoomPixelsNear]
  );
  // A fit stops at the slider's sparse end: nearer than that is for the hand.
  const fitBounds = useMemo(
    () => ({ min: mapRoomPixelsFloor, max: mapRoomPixelsSparse }),
    [mapRoomPixelsFloor, mapRoomPixelsSparse]
  );
  /* What is drawn: the zoom inside its bounds, the pan inside the drawing. */
  const view = useMemo<View>(
    () => within({ perRoom: Math.min(bounds.max, Math.max(bounds.min, zoom)), pan }, extent),
    [bounds, zoom, pan, extent]
  );
  const viewport = useMemo(() => ({ view, box: size }), [view, size]);
  const detail = detailAt(view.perRoom, mapRoomPixelsDense);
  const [panning, setPanning] = useState(false);

  /*
   * Measured from the laid-out element and re-measured whenever that changes.
   * A railed map has a declared height and settles once; a float is dragged,
   * and every drag is a new answer. `ResizeObserver` rather than a window
   * resize listener: a float is resized without the window changing at all,
   * and a splitter drag changes the rail's width with the window fixed.
   */
  useLayoutEffect(() => {
    const node = box.current;
    if (node === null) return;
    const measure = (): void => {
      const rect = node.getBoundingClientRect();
      setSize((current) =>
        current.width === rect.width && current.height === rect.height
          ? current
          : { width: rect.width, height: rect.height }
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  /*
   * The rectangle asked for, keyed on its centre: kept while it still serves
   * the window (`stillCovers`), so a pan inside its inner half asks for
   * nothing, and replaced with the window plus its margin once it does not.
   */
  const [asked, setAsked] = useState<{ centre: RoomId | null; window: MapWindow } | null>(null);
  const visible = windowForView(view, size, 0, mapUnmeasuredReach);
  const region = map.centre === centre ? map.extent : null;
  if (asked === null || asked.centre !== centre || !stillCovers(asked.window, visible, region)) {
    setAsked({ centre, window: windowForView(view, size, mapWindowMargin, mapUnmeasuredReach) });
  }
  const area = asked !== null && asked.centre === centre ? asked.window : null;

  /*
   * A fit the hand has not taken over widens with each answer: the window
   * it zooms out to asks for more of the page's rooms, until all of them
   * placed are in view.
   */
  const [touchedFit, setTouchedFit] = useState<ReadonlySet<RoomId> | null>(null);
  const fitting = fit !== null && touchedFit !== fit;
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const touch = useCallback((): void => {
    setTouchedFit(fitRef.current);
    used.current?.();
  }, []);

  /*
   * The fit, stated from the neighbourhood drawn around this centre only: a
   * map still around the last centre has every room somewhere else.
   */
  const fitted = useRef<Fitting>({ rooms: null, perRoom: Infinity });
  useEffect(() => {
    if (!fitting || map.centre !== centre) return;
    if (fitted.current.rooms !== fit) fitted.current = { rooms: fit, perRoom: Infinity };
    const state = fitted.current;
    const next = fittedTo(map.cells, fit, size, fitBounds, fitKeep);
    // A narrower fetch places fewer of the rooms; the wider fit stands.
    if (next === null || next.perRoom > state.perRoom) return;
    state.perRoom = next.perRoom;
    setPan(next.pan);
    onZoom(next.perRoom);
  }, [fitting, fit, fitKeep, map, centre, size, fitBounds, setPan, onZoom]);

  /* The latest of what the fetch reports to, read from inside its promise. */
  const loaded = useRef(onLoaded);
  loaded.current = onLoaded;

  useEffect(() => {
    if (centre === null) {
      setMap(EMPTY_MAP);
      loaded.current?.(EMPTY_MAP);
      return;
    }
    const reference = asRoomReference(centre);
    if (reference === null) {
      // A centre that cannot be read is refused out loud, and the previous
      // neighbourhood is not left drawn under it: an empty picture refuses
      // where a stale one lies.
      console.error(`[${name}] map centre ${centre} is not a room reference`);
      setMap(EMPTY_MAP);
      loaded.current?.(EMPTY_MAP);
      return;
    }
    if (area === null) return;
    let live = true;
    void load(reference.map, reference.room, area)
      .then((next) => {
        // The centre can change while this is in flight; a late answer must
        // not paint a map of somewhere the eye has already left.
        if (!live) return;
        setMap(next);
        loaded.current?.(next);
      })
      .catch((error) => {
        // A failed fetch must not leave the previous neighbourhood on screen
        // with the marks in the wrong places. The cause has no room on the
        // card, so it goes to the console rather than nowhere.
        console.error(`[${name}] map around ${centre}: ${errorMessage(error)}`);
        if (!live) return;
        setMap(EMPTY_MAP);
        loaded.current?.(EMPTY_MAP);
      });
    return () => {
      live = false;
    };
  }, [centre, load, name, area]);

  /*
   * The wheel, read off refs: the listener is registered once, and what it
   * needs — the view, its bounds, the drawing's extent, where to report —
   * moves under it.
   */
  const drawn = map.cells.length > 0;
  const latest = useRef({ view, bounds, extent, drawn, onZoom, setPan, touch });
  latest.current = { view, bounds, extent, drawn, onZoom, setPan, touch };
  useEffect(() => {
    const node = box.current;
    if (node === null) return;
    const onWheel = (event: WheelEvent): void => {
      const current = latest.current;
      if (!current.drawn) return;
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const next = zoomedAt(
        current.view,
        { width: rect.width, height: rect.height },
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        wheelFactor(event.deltaY, tuning().mapZoomStepPercent),
        current.bounds
      );
      if (next === current.view) return;
      current.touch();
      const kept = within(next, current.extent);
      // Both in one event, so React commits them together: the pan alone at
      // the old zoom would draw one frame with the pointer's room elsewhere.
      current.setPan(kept.pan);
      current.onZoom(kept.perRoom);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, []);

  /*
   * The drag. Begun on the background only — a room or a way out is a
   * control with a click of its own — and stated from where it began, so a
   * long drag cannot drift. Captured, so a hand that leaves the box mid-drag
   * keeps dragging, and released on the way out whatever happens.
   */
  const drag = useRef<{ pointer: number; x: number; y: number; from: View; live: boolean } | null>(
    null
  );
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
      touch();
      setPanning(true);
    }
    setPan(within(dragged(at.from, dx, dy), extent).pan);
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

  return (
    /*
     * The box the legend is measured *out* of: the view inside takes what the
     * legend leaves, which is what makes a map dragged bigger show more rooms
     * rather than the same rooms drawn larger. The surface around it places
     * this element; it never sizes it.
     */
    <div className="map-box" data-legend={legend}>
      <div
        className="map-view"
        data-panning={panning ? 'true' : undefined}
        onMouseDown={keepFocus}
        onPointerCancel={onPointerEnd}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        ref={box}
      >
        {drawn ? (
          <MapPlan
            {...picture}
            detail={detail}
            /* Away from the surface's centre, its loud ring stays on the room
               it marked: the character, or the route's destination. */
            focus={looking ? 'centre' : picture.focus}
            map={map}
            onLook={onLook ?? lookAndUse}
            style={style}
            viewport={viewport}
            you={looking && picture.focus !== 'centre' ? handed : picture.you}
          />
        ) : (
          empty
        )}
        {looking && (
          <button
            className="chip pick map-back"
            onClick={goHome}
            onMouseDown={keepFocus}
            type="button"
          >
            {looked.homeName === null
              ? t('cards.map.back')
              : t('cards.map.backTo', { roomName: looked.homeName })}
          </button>
        )}
      </div>
      {/* The builder's own keys where the builder's own marks are, which is
          the one thing the legend asks of the surface — and it asks the
          picture's props rather than the surface, so the two cannot disagree. */}
      <MapLegend
        builder={picture.marks !== undefined}
        layout={legend}
        plain={drawn && detail === 'plain'}
        style={style}
      />
    </div>
  );
}

export default memo(MapView);
