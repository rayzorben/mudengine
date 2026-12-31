/**
 * The map itself, drawn, without the card around it: the window on a
 * neighbourhood, the area names, the edge arrow and the legend. The rooms are
 * `CompassPicture`'s (`MapCompass`). The fetch, the pan and the zoom are
 * `MapView`'s, which is the only thing that draws this. Vector shapes in the
 * design language: the client derives this map, so the character-cell rule of
 * the console does not reach it. See `mudengine-ui` › `parts/map.md`.
 */
import { memo, useCallback, useMemo, useState } from 'react';

import { AreaNames, AreaRibbons } from './MapAreas';
import { CompassKeys, CompassPicture } from './MapCompass';
import { EdgeArrow } from './MapWalker';
import Popup from './Popup';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { BuilderMarks, TeleportPress, WalkedTrail, Walker } from '../lib/mapPicture';
import { revealAt } from '../lib/mapReveal';
import { viewBoxFor, type Box, type MapDetail, type MapView, type RoomMarks } from '../lib/mapView';
import {
  DEFAULT_MAP_LEGEND,
  layoutMap,
  NO_TRAIL,
  roomPixelsFor,
  trailOf,
  type LocalMap,
  type MapAway,
  type MapLegendLayout
} from '@shared/map';
import { mapAreas } from '@shared/areas';
import type { RoomId } from '@shared/world';
import { tuning } from '../lib/tuning';

export interface MapPlanProps {
  map: LocalMap;
  /**
   * What the picture shows: the zoom and pan the eye is at, and the box it is
   * being drawn in. Required, because this is always a window — `MapView`
   * measures the box and holds the view, and nothing else draws this.
   */
  viewport: { view: MapView; box: Box };
  /**
   * Every mark, or plain shapes below the slider's dense end (`detailAt`,
   * todo 130): the `you` ring and the route are drawn at every zoom.
   */
  detail: MapDetail;
  /**
   * What the loud ring is marking, in words.
   *
   * The ring itself is always on the map's centre — `localMap` lays the
   * neighbourhood out from one room and that room is `here` — so this changes
   * only what the picture is *called*. The card centres on the character and
   * says "you"; the route panel centres on the destination and must not, or
   * the one deliberately loud element on screen would be claiming the
   * character is somewhere it is not.
   */
  focus?: 'here' | 'destination' | 'centre';
  /**
   * The room the character is standing in, to ring as *you* when the centre
   * is something else — the builder's map is centred on wherever the reader
   * has taken it, and the character is wherever it is. Only drawn where the
   * map shows that room; absent, the centre wears the ring per `focus`.
   */
  you?: RoomId | null;
  /**
   * What a **click** on a room does, where the click is the surface's own: the
   * loop builder's pick. It outranks `onPeek`, which the click otherwise
   * settles — one of the two owns the click and the caller says which by
   * handing this in.
   *
   * Absent where there is nothing for a click to do beyond settling the panel,
   * which is every surface but the builder. A room with neither is drawn as a
   * picture rather than a control, per the rule that a control bound to
   * nowhere is worse than none.
   */
  onChoose?: (map: number, room: number) => void;
  /**
   * The loop builder's own marks (`BuilderMarks`): numbered pins, the
   * selected stop and the way per leg, drawn by `MapBuilderMarks`. The builder
   * hands in no `path`, so no route trail is drawn under them.
   */
  marks?: BuilderMarks;
  /**
   * A way up or down was pressed: look at the room it leads to. Every map
   * draws the ways up and down as controls beside the room, because the plane
   * cannot show the level above and a mark with nowhere to go left the reader
   * guessing where the stairs lead (2026-09-27). `MapView` answers it by
   * recentring on the landing room unless the surface looks for itself.
   */
  onLook: (away: MapAway) => void;
  /**
   * What a press on a teleport does, and only where it is handed in are
   * teleports drawn: the builder's is a pick, every other map's opens the
   * route panel on the room it lands in (todo 147). A teleport is never a
   * look, since nothing on this side shows what is through it.
   */
  onTeleport?: TeleportPress;
  /**
   * The rooms of a way, in walking order: on the Map card the walk in
   * progress from the room stood in (`WalkProgress.path`) or a preview page's
   * leg, in the route panel the whole way to the destination (`pathOf`).
   *
   * Drawn over the corridors it walks along, and *only* over corridors this
   * map already draws: a route runs through rooms the projection may have
   * folded away, and a straight line between two placed-but-unjoined rooms
   * would invent a passage. Empty while nothing is being walked.
   */
  path?: readonly RoomId[];
  /**
   * The loop stops this lap has still to reach — `LoopProgress.remainingStops`.
   *
   * Marks rather than a line, because a loop is a list of *places*: the legs
   * between them are planned when they are walked, so the only honest line is
   * the one being walked now, which arrives here as `path`.
   */
  stops?: readonly RoomId[];
  /**
   * A pointer came to rest on a room, or left it: open the room's quick view
   * beside it, and let the caller's linger start.
   *
   * Every map offers it — the card, the route panel's picture of where a
   * route ends, and the builder's chooser — because *what is in that lair* is
   * a question about the room and not about the surface it was drawn on.
   *
   * The dwell itself is on the room (`roomHandlers`), because that is where
   * the pointer is; what the panel *is* and how long it lingers afterwards
   * belong to the caller, which owns the one-panel-at-a-time rule. Absent
   * where there is nothing to open — a pinned float has no realm of its own
   * to ask.
   */
  onPeek?: (room: RoomId, at: SVGGElement, settled: boolean) => void;
  onPeekEnd?: () => void;
  /**
   * What every map draws on its rooms (`useRoomMarks`). Required, so no
   * surface draws a map without them.
   *
   * `finds` are the rooms this realm's find log names, where searching has
   * turned something up. A **mark**, not a kind: `RoomKind` is a closed,
   * priority-ordered union, and "there is something hidden here" is exactly
   * the fact you want beside a lair. Drawn as a dot on the corner, over
   * whatever the room already is.
   *
   * `corpses` are the rooms the character's corpses lie in, each drawn as
   * `CorpseMark`, the one mark that pulses, since it is somewhere to go back
   * to.
   */
  rooms: RoomMarks;
  /** The character this map follows (`Walker`), or null on a map that follows nobody. */
  walker: Walker | null;
}

const NO_ROOMS: readonly RoomId[] = [];
const ORIGIN = { x: 0, y: 0 } as const;

function MapPlan({
  map,
  viewport,
  detail,
  focus = 'here',
  you = null,
  onChoose,
  marks,
  onLook,
  onTeleport,
  onPeek,
  onPeekEnd,
  path = NO_ROOMS,
  stops = NO_ROOMS,
  rooms,
  walker
}: MapPlanProps) {
  /*
   * Laid out once per neighbourhood, not once per render: a pan re-renders
   * this for a new viewBox a dozen times a second, and the drawing under it
   * has not changed. The picture below is memoised on the same values, so
   * what a pan actually costs is one attribute on one element.
   */
  const drawing = useMemo(() => layoutMap(map), [map]);
  const centre = useMemo(() => drawing.nodes.find((node) => node.here), [drawing]);
  /*
   * Where the character is going, over the map of where it is.
   *
   * Skipped outright when there is nothing planned, so a client standing
   * still pays nothing for a feature it is not using — and `NO_TRAIL` is a
   * constant, so the empty case is the same value on every render.
   */
  const trail = useMemo(
    () =>
      path.length === 0 && stops.length === 0
        ? NO_TRAIL
        : trailOf(drawing, path, stops, tuning().mapTrailBands),
    [drawing, path, stops]
  );

  /*
   * A `Set`, built once per change of the log rather than per drawn room: the
   * question is asked for every cell on the map and the log grows all session,
   * which is the `O(N²)` the standards name.
   */
  const found = useMemo(() => new Set(rooms.finds), [rooms.finds]);
  // Zoomed out, the areas the glow and the names are drawn from, once.
  const areas = useMemo(
    () =>
      detail === 'plain' ? mapAreas(drawing.nodes, drawing.links, tuning().mapAreaRooms) : null,
    [detail, drawing]
  );
  const hues = useMemo(
    () =>
      areas === null
        ? undefined
        : new Map([...areas.of].map(([room, at]) => [room, areas.areas[at]!.hue])),
    [areas]
  );
  // The room the character stands in, by the same rule as the loud ring; null while unknown.
  const followed = focus === 'centre' ? you : (centre?.id ?? null);
  const { mapRoomPixelsDense, mapRoomPixelsSparse, mapShapePixels } = tuning();
  /*
   * Zoomed out, how far in the room tiles have come; every room
   * otherwise, and at any zoom on a map whose click is a pick (the builder),
   * where a room with no tile could not be chosen.
   */
  const reveal =
    areas === null || onChoose !== undefined
      ? 1
      : revealAt(viewport.view.perRoom, mapShapePixels, mapRoomPixelsDense);

  /*
   * The viewBox: the window, stated in map units about the centre room. The
   * box clips at its own edge, so nothing is padded for the rings — what
   * falls outside the window is outside the window, which is what a window is.
   */
  const shown = viewBoxFor(viewport.view, viewport.box, centre ?? ORIGIN);
  const viewBox = `${shown.x} ${shown.y} ${shown.width} ${shown.height}`;
  // The gravestone keeps the size it has at the slider's middle when zoomed further out.
  const corpseScale = Math.max(
    1,
    roomPixelsFor(0.5, mapRoomPixelsSparse, mapRoomPixelsDense) / viewport.view.perRoom
  );

  return (
    <svg
      aria-label={
        focus === 'destination'
          ? t('cards.map.svgAriaLabelDestination', {
              roomCount: map.cells.length,
              roomName: centre?.name ?? t('cards.map.destinationFallback')
            })
          : t('cards.map.svgAriaLabel', {
              roomCount: map.cells.length,
              roomName:
                centre?.name ??
                (focus === 'centre' ? t('cards.map.centreFallback') : t('cards.map.hereFallback'))
            })
      }
      className="map-plan"
      data-walked={walker !== null && walker.walked !== null}
      role="img"
      viewBox={viewBox}
    >
      {areas !== null && <AreaRibbons areas={areas} drawing={drawing} reveal={reveal} />}
      {/* Memoised apart from the viewBox, so a pan or a zoom never reconciles two hundred rooms. */}
      <CompassPicture
        corpses={rooms.corpses}
        corpseScale={corpseScale}
        detail={detail}
        hues={hues}
        reveal={reveal}
        drawing={drawing}
        focus={focus}
        marks={marks}
        onLook={onLook}
        onTeleport={onTeleport}
        found={found}
        onChoose={onChoose}
        onPeek={onPeek}
        onPeekEnd={onPeekEnd}
        trail={trail}
        walker={walker}
        you={you}
      />
      {/* Over the picture and outside its memo: these follow the zoom and the pan. */}
      {areas !== null && <AreaNames areas={areas} perRoom={viewport.view.perRoom} />}
      {walker !== null && focus !== 'destination' && (
        <EdgeArrow
          home={walker.home}
          perRoom={viewport.view.perRoom}
          placed={followed !== null && drawing.nodes.length > 0}
          shown={shown}
          target={drawing.nodes.find((node) => node.id === followed)}
        />
      )}
    </svg>
  );
}

/**
 * What the shapes mean, drawn where the Map card's setting says (user,
 * 2026-10-21): `key`, a chip in the picture's corner that opens the keys in
 * a popup over it, so the picture takes the whole box; `column`, every key
 * beside the picture. Either way the box never changes size with what is
 * drawn: the chip and the zoomed-out line are over the picture, always laid
 * out, and the column is listed whole.
 */
export function MapLegend({
  builder = false,
  plain = false,
  layout = DEFAULT_MAP_LEGEND,
  walked = null
}: {
  builder?: boolean;
  plain?: boolean;
  layout?: MapLegendLayout;
  /** The trail the map draws, for its key (`CompassKeys`). */
  walked?: WalkedTrail | null;
}) {
  const [opened, setOpened] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setOpened(null), []);
  if (layout === 'column') {
    return (
      <div className="map-legend map-keys from-medium" data-layout="column">
        {/* Always laid out, shown only zoomed out past the dense end, so the
            column keeps its height as the wheel crosses it (todo 130). */}
        <span data-kind="plain" data-shown={plain ? 'true' : 'false'}>
          {t('cards.map.legendPlain')}
        </span>
        <CompassKeys builder={builder} walked={walked} />
      </div>
    );
  }
  return (
    <div className="map-legend from-medium" data-layout="key">
      <span data-kind="plain" data-shown={plain ? 'true' : 'false'}>
        {t('cards.map.legendPlain')}
      </span>
      <button
        aria-expanded={opened !== null}
        aria-pressed={opened !== null}
        className="chip pick map-key"
        onClick={(event) => setOpened(opened === null ? event.currentTarget : null)}
        onMouseDown={keepFocus}
        type="button"
      >
        {t('cards.map.legendKey')}
      </button>
      {opened !== null && (
        <Popup
          at={opened}
          className="map-key-panel map-keys"
          label={t('cards.map.legendPanel')}
          onDismiss={close}
          role="dialog"
        >
          <CompassKeys builder={builder} walked={walked} />
        </Popup>
      )}
    </div>
  );
}

export default memo(MapPlan);
