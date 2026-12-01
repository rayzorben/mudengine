/**
 * The map itself, drawn — without the card around it.
 *
 * It was the whole of `MapCard` until the route panel needed the same picture
 * of somewhere *else*: a destination's neighbourhood, from the destination's
 * own point of view, beside the plan for getting there. Two SVGs drawing the
 * same realm data in two files is two pictures that come to disagree about
 * what a door looks like, so the drawing moved here and both surfaces call it.
 *
 * What stayed in the card is what is *about* a card: the fetch keyed on where
 * the character is standing, the folded-rooms badge and the empty state — and
 * since the map became something to pan and zoom, those live in `MapView`,
 * which both cards share.
 *
 * One way of looking at the picture: the SVG shows exactly what a box of that
 * size can hold at that zoom, centred where the eye was taken. It is always a
 * window, because `MapView` is the only thing that draws this and every
 * surface draws it through `MapView`. Given no `viewport` it used to *fit*
 * instead — the whole neighbourhood scaled into the box, which is what the
 * route panel's strip did until 2026-09-14. Two ways of looking at one
 * picture is two pictures, and the one that fitted was also the one that
 * never learnt to pan.
 *
 * Drawn as vector shapes. It was character cells first, on the argument that
 * the game draws its own maps that way — but this map is not the game's. It is
 * derived by the client and never crosses the wire, so the character-cell rule
 * that governs the console does not reach it. It is chrome, and chrome follows
 * the design language.
 */
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';

import { CorpseKey, CorpseMark } from './CorpseMark';
import Popup from './Popup';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { viewBoxFor, type Box, type MapDetail, type MapView, type RoomMarks } from '../lib/mapView';
import {
  DEFAULT_MAP_LEGEND,
  layoutMap,
  MAP_CELL,
  NO_TRAIL,
  roomPixelsFor,
  trailOf,
  type LocalMap,
  type MapAway,
  type MapDrawing,
  type MapLegendLayout,
  type MapNode,
  type MapTrail,
  type RoomKind
} from '@shared/map';
import type { SurvivalLevel } from '@shared/survival';
import type { RoomId } from '@shared/world';
import { tuning } from '../lib/tuning';
import { VORTEX_DOT, vortexArms } from '../lib/vortex';

/**
 * What is drawn *on* a room, and how far past the room's own radius each one
 * reaches — its offset, and the stroke it is drawn with, because a stroke
 * straddles the path it follows and half of it lies outside.
 *
 * One table, so that two marks at the same radius cannot be written as two
 * different numbers: the `you` ring is `radius + 2.2` with an 0.8 stroke, and
 * the lap's stop ring must sit exactly on it or the two read as rings of
 * different kinds. It was also read by the fitted viewBox's padding, which
 * was a separately-written `radius + 2` and so drew every ring on a room at
 * the edge of the neighbourhood *outside* the box — sheared off flat by the
 * card's heading. The window pads nothing and clips at its own edge, which is
 * what a window is, but the numbers stay in one place.
 *
 * The room shapes themselves are not in here because they cannot be the
 * constraining ones: the widest is the lair's diamond at `radius + 0.6` with
 * an 0.5 stroke — `radius + 0.85`, a third of the rings' reach. Anything added
 * that reaches further than a ring belongs in this table.
 */
const MARKS = {
  /** The route's halo. Filled, no stroke, so it reaches exactly its radius. */
  onroute: { over: 1.6, stroke: 0 },
  /** A stop this lap still owes, dashed. */
  stop: { over: 2.2, stroke: 0.8 },
  /** Which room is mine — the one deliberately loud element on the surface. */
  you: { over: 2.2, stroke: 0.8 },
  /** The builder's start: the red ring the request asked for. */
  start: { over: 2.2, stroke: 0.8 },
  /** A room the builder was clicked on. */
  pick: { over: 1.6, stroke: 0.8 },
  /** A room the builder's way runs through without having been clicked. */
  through: { over: 1.6, stroke: 0.5 },
  /** The corpse's ring (`CorpseMark`), outside the `you` ring so standing on the corpse shows both. */
  corpse: { over: 3, stroke: 0.7 }
} as const;

/**
 * The find dot's radius, in the same units the room's own radius is in.
 *
 * Not in `MARKS`: everything there is measured *over the room's radius*, and
 * this one sits on the corner rather than around the room, so it reaches no
 * further than the room already does.
 */
const FIND_DOT = 1.1;

/**
 * How far out the off-plane controls sit, past the room's radius, the size of
 * their glyph, the stroke they wear and the hit target round each — `MARKS`'
 * shape, kept apart because they sit beside the room rather than round it.
 *
 * `vortex` is a teleport's radius (todo 147). Rooms are `MAP_CELL` 10 apart
 * with a radius of 3, so the gap to a west neighbour is 4 units, and a vortex
 * centred in it fits at 1.8 with its stroke. A cell is drawn at 10 to 40
 * pixels, so that is a 7 to 29 pixel glyph; at the chevrons' 1.5, beside the
 * room, a spiral was 3 pixels wide.
 */
const AWAY = { over: 2.4, size: 1.5, vortex: 1.8, stroke: 0.6, hit: 1.2 } as const;

/** A press on a teleport: the builder's pick, or a route to where it lands. */
export interface TeleportPress {
  means: 'pick' | 'route';
  take(away: MapAway, from: RoomId): void;
}

/**
 * The shape a room is drawn as.
 *
 * Shape carries the meaning and colour reinforces it, never the other way
 * round: §6 of the design language forbids stating a condition by hue alone,
 * and a map read at a glance in a fight is exactly where that matters. The
 * legend names all four.
 *
 * **Every one of them carries `map-shape`, and that class is load-bearing.**
 * The room's fill and edge used to be stated as `.map-room > circle` — *any*
 * child of the kind — which is a rule about position rather than about what
 * the element is, and a room's group holds marks that are not its shape: the
 * `you` ring, the route halo, the lap's ring. At `(0,1,1)` it outranked each
 * of their own single-class rules at `(0,1,0)`, so all three were painted the
 * room's grey and the shop's amber instead of their own colours — the `you`
 * ring drew as a filled grey disc behind the accent square for as long as the
 * map has existed, and the two marks added for the route inherited it whole.
 * Naming the shape is what lets a rule mean *the shape* and no longer catch
 * whatever else the group happens to hold.
 */
/**
 * A small arrowhead at the middle of a leg, pointing the way it is walked.
 *
 * Returned as `points` for a polygon in the map's own coordinate space, so it
 * zooms with everything else rather than staying one size while the rooms grow
 * — the map is a window on a drawing and a fixed-size mark on it would be a
 * pixel constant in the layout path, which no part of this client is allowed.
 *
 * Sized off the room's radius for the same reason, and deliberately small: it
 * says which way, and the line says where. At a third of a room it reads at the
 * sparse end and disappears politely into the stroke at the dense one, which is
 * the right way round — a lap drawn at ten pixels a room is being read for its
 * shape, not its direction.
 *
 * The midpoint, not the end: an arrowhead at the end of a leg lands on the room
 * marker and fights with it, and every leg's end is another leg's start.
 */
export function arrowAt(
  leg: { x1: number; y1: number; x2: number; y2: number },
  scale?: number
): string {
  // The legend's keys are drawn in a 12-unit box rather than in map units, so
  // they hand in their own size — the same thing the trap's key does.
  const size = scale ?? tuning().mapRoomRadius / 1.5;
  const dx = leg.x2 - leg.x1;
  const dy = leg.y2 - leg.y1;
  const length = Math.hypot(dx, dy);
  // A corridor of no length has no direction to state. Zero would divide to
  // NaN and put `points="NaN,NaN …"` in the DOM, which paints nothing and
  // reports nothing.
  if (length === 0) return '';
  const ux = dx / length;
  const uy = dy / length;
  const mx = (leg.x1 + leg.x2) / 2;
  const my = (leg.y1 + leg.y2) / 2;
  // The tip, and two barbs behind it at right angles to the way it points.
  const tipX = mx + ux * size;
  const tipY = my + uy * size;
  const backX = mx - ux * size * 0.35;
  const backY = my - uy * size * 0.35;
  const wing = size * 0.62;
  return [
    `${round(tipX)},${round(tipY)}`,
    `${round(backX - uy * wing)},${round(backY + ux * wing)}`,
    `${round(backX + uy * wing)},${round(backY - ux * wing)}`
  ].join(' ');
}

/** Two decimals is under a thousandth of a room and keeps the DOM readable. */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function shape(node: MapNode, kind: RoomKind = node.kind) {
  // The room's radius, read once per shape rather than six times.
  const r = tuning().mapRoomRadius;
  if (kind === 'shop') return <circle className="map-shape" cx={node.x} cy={node.y} r={r} />;
  /* A bank: the shop's circle with a `$` in it, in gold — where the money is. */
  if (kind === 'bank') {
    return (
      <>
        <circle className="map-shape" cx={node.x} cy={node.y} r={r + 0.4} />
        <text className="map-bank" textAnchor="middle" x={node.x} y={node.y + 1.15}>
          $
        </text>
      </>
    );
  }
  if (kind === 'lair') {
    const points = [
      `${node.x},${node.y - r - 0.6}`,
      `${node.x + r + 0.6},${node.y}`,
      `${node.x},${node.y + r + 0.6}`,
      `${node.x - r - 0.6},${node.y}`
    ].join(' ');
    return <polygon className="map-shape" points={points} />;
  }
  return (
    <rect
      className="map-shape"
      height={r * 2}
      rx={1.1}
      width={r * 2}
      x={node.x - r}
      y={node.y - r}
    />
  );
}

/**
 * The hazard triangle a trapped corridor wears, centred on a point.
 *
 * One function for the map and its legend, so the key looks like the thing it
 * names. Sized to the corridor: a room is `mapRoomRadius` (3) from its centre
 * and rooms sit `MAP_CELL` (10) apart, so the passage between two edges is
 * four units and a door's bar is 4.2 across; this is 3.2 wide and 2.8 tall,
 * which reads as a mark on the passage rather than a third room in it.
 */
function trapPoints(x: number, y: number, scale = 1): string {
  const w = 1.6 * scale;
  const up = 1.6 * scale;
  const down = 1.2 * scale;
  return `${x},${y - up} ${x + w},${y + down} ${x - w},${y + down}`;
}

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
   * The loop builder's own marks: the start in red, every room clicked in
   * green, and every room the planned way runs through in a thinner green.
   * The way itself arrives as `path` and draws as the ordinary trail.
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
   * The dwell itself is here, on the room, because that is where the pointer
   * is; what the panel *is* and how long it lingers afterwards belong to the
   * caller, which owns the one-panel-at-a-time rule. Absent where there is
   * nothing to open — a pinned float has no realm of its own to ask.
   */
  onPeek?: (room: RoomId, at: SVGGElement, settled: boolean) => void;
  onPeekEnd?: () => void;
  /**
   * What every map draws on its rooms (`useRoomMarks`). Required, so no
   * surface draws a map without them.
   *
   * `finds` are the rooms this realm's find log names, where searching has
   * turned something up. A **mark**, not a kind: `RoomKind` is a closed, priority-ordered union and
   * one shape per room, so folding this into it would fight lairs and shops for
   * the shape and only ever show on a plain room — while "there is something
   * hidden here" is exactly the fact you want beside a lair. Drawn as a dot on
   * the corner instead, over whatever the room already is.
   *
   * A dot rather than a bolder room or a flashing one: a bold room says
   * something about the *room*, and this is a note attached to it. The one
   * mark that pulses is the corpse's, which is somewhere to go back to.
   *
   * `corpses` are the rooms the character's corpses lie in, each drawn as
   * `CorpseMark`.
   */
  rooms: RoomMarks;
}

export interface BuilderMarks {
  start: RoomId | null;
  picks: ReadonlySet<RoomId>;
  through: ReadonlySet<RoomId>;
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
  rooms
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

  /*
   * The viewBox: the window, stated in map units about the centre room. The
   * box clips at its own edge, so nothing is padded for the rings — what
   * falls outside the window is outside the window, which is what a window is.
   */
  const shown = viewBoxFor(viewport.view, viewport.box, centre ?? ORIGIN);
  const viewBox = `${shown.x} ${shown.y} ${shown.width} ${shown.height}`;
  // The gravestone keeps the size it has at the slider's middle when zoomed further out.
  const { mapRoomPixelsDense, mapRoomPixelsSparse } = tuning();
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
      role="img"
      viewBox={viewBox}
    >
      <Picture
        corpses={rooms.corpses}
        corpseScale={corpseScale}
        detail={detail}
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
        you={you}
      />
    </svg>
  );
}

/**
 * Everything inside the SVG, memoised apart from the viewBox around it, so
 * that panning and zooming — which change only where the window is — never
 * reconcile two hundred rooms and their corridors.
 */
export const Picture = memo(function Picture({
  corpses,
  corpseScale = 1,
  detail = 'full',
  drawing,
  focus,
  found,
  marks,
  onLook,
  onTeleport,
  onChoose,
  onPeek,
  onPeekEnd,
  trail,
  you
}: {
  /** Drawn at every zoom, over everything, at least `corpseScale` times their size. */
  corpses: readonly RoomId[];
  corpseScale?: number;
  /** `plain` leaves out every mark but the `you` ring, the route and the builder's rings. */
  detail?: MapDetail;
  drawing: MapDrawing;
  focus: 'here' | 'destination' | 'centre';
  /** Rooms the realm's find log names. A `Set`, asked once per drawn room. */
  found: ReadonlySet<RoomId>;
  marks: BuilderMarks | undefined;
  /** Absent where nothing answers a way off the plane; none is then drawn. */
  onLook: ((away: MapAway) => void) | undefined;
  onTeleport: TeleportPress | undefined;
  onChoose: ((map: number, room: number) => void) | undefined;
  onPeek: ((room: RoomId, at: SVGGElement, settled: boolean) => void) | undefined;
  onPeekEnd: (() => void) | undefined;
  trail: MapTrail;
  you: RoomId | null;
}) {
  /*
   * The one dwell timer, owned here rather than per room: only one pointer is
   * ever on the picture, so a second room entered has to cancel the first
   * room's countdown rather than run a second one beside it.
   */
  const dwell = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(dwell.current), []);
  const plain = detail === 'plain';
  // Asked per drawn room of a short list: the corpses are a handful, the rooms hundreds.
  const corpseNodes =
    corpses.length === 0 ? [] : drawing.nodes.filter((node) => corpses.includes(node.id));
  return (
    <>
      {/* Corridors first, so a room always sits on top of its own links. */}
      <g className="map-links">
        {drawing.links.map((link, index) => (
          <line
            data-kind={plain ? undefined : link.obstacle?.kind}
            key={index}
            x1={link.x1}
            x2={link.x2}
            y1={link.y1}
            y2={link.y2}
          >
            {!plain && link.obstacle && <title>{link.obstacle.detail}</title>}
          </line>
        ))}
      </g>

      {/*
       * The way ahead, drawn along the corridors it walks.
       *
       * Over the corridors and under the obstacle bars, deliberately: a
       * route through a shut door has to keep looking wrong at the step that
       * will not work, and a line painted over the bar would hide exactly the
       * thing the player needs to see before walking into it.
       */}
      {/*
        `data-band` rather than a stroke chosen here: colour lives in
        `tokens.css`, so what this says is *which pass* the leg belongs to and
        the stylesheet says what that looks like — which is also what lets a
        theme repaint it.

        The arrow is drawn per leg and points the way it is walked, which is
        the whole reason `MapTrailLeg` is oriented by travel rather than by the
        link's own ends. `marker-mid` and friends are deliberately not used: a
        marker inherits the stroke rather than the band's colour without a
        marker element per band, and four of those to avoid one polygon is the
        wrong trade.
      */}
      <g className="map-trail">
        {trail.legs.map((leg, index) => (
          <g data-band={leg.band} key={index}>
            <line x1={leg.x1} x2={leg.x2} y1={leg.y1} y2={leg.y2} />
            <polygon className="map-trail-arrow" points={arrowAt(leg)} />
          </g>
        ))}
      </g>

      {/*
       * What stands in the way, drawn on the corridor rather than on
       * either room: the rooms on both sides of a door are ordinary, and
       * a route that will not work needs to look wrong at the step that
       * will not work.
       */}
      {/*
        The whole corridor is the hover target, not the two-pixel bar
        across it. A mark small enough to read at this scale is far too
        small to point at.
      */}
      <g className="map-reach">
        {!plain &&
          drawing.links
            .filter((link) => link.obstacle)
            .map((link, index) => (
              <line key={index} x1={link.x1} x2={link.x2} y1={link.y1} y2={link.y2}>
                <title>{link.obstacle!.detail}</title>
              </line>
            ))}
      </g>

      <g className="map-blocks">
        {!plain &&
          drawing.links
            .filter((link) => link.obstacle)
            .map((link, index) => {
              const mx = (link.x1 + link.x2) / 2;
              const my = (link.y1 + link.y2) / 2;
              /*
               * A trap is not a bar. A bar says *shut*, and a trap is not shut:
               * the route walks straight through it and takes the hit, which is
               * the one obstacle on this map the character cannot open, pay or
               * search for. So it is its own shape — the hazard triangle,
               * upright whichever way the corridor runs, because it is a glyph
               * rather than a gate across the passage. It was a bar in a second
               * hue for as long as the map existed, and §6 says hue alone may
               * not carry a condition: the legend had no entry for it and a red
               * bar beside an amber one read as a door of another kind.
               */
              if (link.obstacle!.kind === 'trap') {
                return (
                  <polygon
                    className="map-trap"
                    data-kind="trap"
                    key={index}
                    points={trapPoints(mx, my)}
                  >
                    <title>{link.obstacle!.detail}</title>
                  </polygon>
                );
              }
              // Across the corridor, so it reads as a bar in the way rather
              // than a mark beside it.
              const along = Math.atan2(link.y2 - link.y1, link.x2 - link.x1);
              const nx = Math.cos(along + Math.PI / 2) * 2.1;
              const ny = Math.sin(along + Math.PI / 2) * 2.1;
              return (
                <line
                  data-kind={link.obstacle!.kind}
                  key={index}
                  x1={mx - nx}
                  x2={mx + nx}
                  y1={my - ny}
                  y2={my + ny}
                >
                  <title>{link.obstacle!.detail}</title>
                </line>
              );
            })}
      </g>

      {drawing.nodes.map((node) => {
        // Plain: one shape for every room, with only the room stood in told apart.
        const kind: RoomKind = plain ? (node.here ? 'here' : 'room') : node.kind;
        const pick = onChoose;
        const peekHere = onPeek;
        /*
         * What a click on a room does, and the two are ranked rather than
         * exclusive: **a surface that gave the click a meaning of its own
         * keeps it, and everywhere else the click settles the quick view.**
         *
         * The builder is the one surface with its own: a click there is a
         * pick, and the panel that opened on the hover goes on lingering
         * beside it. Everywhere else the room's facts are read before the way
         * there is planned, and the walk is a button on the panel rather than
         * one mis-click away.
         *
         * Settled, not hovered: a click nails the panel down, so it survives
         * the pointer leaving on its way to the button.
         */
        const choose =
          pick !== undefined
            ? (): void => {
                const [mapId, roomId] = node.id.split('/');
                pick(Number(mapId), Number(roomId));
              }
            : peekHere !== undefined
              ? (at: SVGGElement): void => peekHere(node.id, at, true)
              : undefined;
        /*
         * A room is a control only where there is somewhere to send the click.
         * Absent a handler it is drawn as a picture, per the standing rule that
         * a control bound to nowhere is worse than none — and `role="button"`
         * on an element that does nothing announces one to a screen reader.
         */
        const control = choose
          ? {
              onClick: (event: ReactMouseEvent<SVGGElement>): void => choose(event.currentTarget),
              onMouseDown: keepFocus,
              onKeyDown: (event: KeyboardEvent<SVGGElement>): void => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                choose(event.currentTarget);
              },
              role: 'button',
              tabIndex: 0
            }
          : {};
        /*
         * A pointer resting on a room opens its quick view; leaving it starts
         * the caller's linger. The dwell is here rather than in the caller
         * because it is a property of *this* pointer on *this* room — sweeping
         * across a map is a dozen rooms a second, and one panel per room
         * crossed is two hundred queries for one question.
         *
         * `onPointerEnter`, not `onPointerOver`: a room is a group of shapes
         * and `over` fires again for every child crossed inside it, which
         * would restart the dwell at each and mean a slow hand never opened
         * anything. Cleared on the way out and when the element goes.
         */
        const peek =
          onPeek === undefined
            ? {}
            : {
                onPointerEnter: (event: ReactPointerEvent<SVGGElement>): void => {
                  const at = event.currentTarget;
                  window.clearTimeout(dwell.current);
                  dwell.current = window.setTimeout(
                    () => onPeek(node.id, at, false),
                    tuning().roomPeekDelayMs
                  );
                },
                onPointerLeave: (): void => {
                  window.clearTimeout(dwell.current);
                  onPeekEnd?.();
                }
              };
        return (
          /*
           * **No `<title>`.** It read *Route to {name}* — written when a room's
           * bare click planned a route, and a claim no click makes on any map
           * now: the card's settles the quick view, the builder's is a pick.
           * The room's own name was not the fix either, because a native
           * tooltip and the quick view both open on a rest and the panel is
           * the better answer to the same question, so the browser's would be
           * a second, smaller one drawn over it.
           *
           * The name survives as the control's accessible name, which is all
           * `<title>` was doing for assistive technology. Realm data, so no
           * dictionary key: `aria-label` takes the room's own spelling.
           */
          <g
            aria-label={choose === undefined ? undefined : node.name}
            className="map-room"
            data-kind={kind}
            data-odds={kind === 'lair' ? node.odds : undefined}
            data-room={node.id}
            key={node.id}
            {...control}
            {...peek}
          >
            {/*
             * A room the route still has to enter. Behind the shape rather
             * than instead of it: what a room *is* — a lair, a shop, a way
             * down — is the reason to look at the map while walking through
             * it, so the route says "through here" around the room's own
             * mark instead of painting over it.
             */}
            {/* Not under the builder's own rings: the halo sits at the same
                radius as the pick ring, and a disc behind a ring is a ring
                nobody can tell from the next one. */}
            {marks === undefined && trail.rooms.has(node.id) && (
              <circle
                className="map-onroute"
                cx={node.x}
                cy={node.y}
                r={tuning().mapRoomRadius + MARKS.onroute.over}
                strokeWidth={MARKS.onroute.stroke}
              />
            )}
            {/*
             * A place this lap still owes. Not drawn on the room the
             * character is standing in, however: the loud ring below already
             * says it is there, and two rings on one room is one ring too
             * many for a map read at a glance.
             */}
            {/*
             * Something has been found here by searching. On the corner rather
             * than around the room, so it never has to compete with the route
             * halo, a lap's stop ring or the loud ring on the room the
             * character is standing in — all of which are about *now*, where
             * this is about what the realm has been hiding.
             */}
            {!plain && found.has(node.id) && (
              <circle
                className="map-find"
                cx={node.x + tuning().mapRoomRadius}
                cy={node.y - tuning().mapRoomRadius}
                r={FIND_DOT}
              />
            )}
            {/* Protected in the realm data (todo 87): the corner opposite a find. */}
            {!plain && node.safe === true && (
              <circle
                className="map-safe"
                cx={node.x - tuning().mapRoomRadius}
                cy={node.y + tuning().mapRoomRadius}
                r={FIND_DOT}
              />
            )}
            {trail.stops.has(node.id) && !node.here && (
              <circle
                className="map-stop"
                cx={node.x}
                cy={node.y}
                r={tuning().mapRoomRadius + MARKS.stop.over}
                strokeWidth={MARKS.stop.stroke}
              />
            )}
            {/*
             * The builder's rings, under the shape for the route halo's
             * reason: what a room *is* stays readable through them. The
             * start is the loud one — the red ring the request asked for —
             * a pick is a heavier green ring than a room merely walked
             * through, so the two kinds of green say which rooms were chosen
             * and which the planner filled in.
             */}
            {marks !== undefined && marks.start === node.id && (
              <circle
                className="map-start"
                cx={node.x}
                cy={node.y}
                r={tuning().mapRoomRadius + MARKS.start.over}
                strokeWidth={MARKS.start.stroke}
              />
            )}
            {marks !== undefined && marks.start !== node.id && marks.picks.has(node.id) && (
              <circle
                className="map-pick"
                cx={node.x}
                cy={node.y}
                r={tuning().mapRoomRadius + MARKS.pick.over}
                strokeWidth={MARKS.pick.stroke}
              />
            )}
            {marks !== undefined &&
              marks.start !== node.id &&
              !marks.picks.has(node.id) &&
              marks.through.has(node.id) && (
                <circle
                  className="map-through"
                  cx={node.x}
                  cy={node.y}
                  r={tuning().mapRoomRadius + MARKS.through.over}
                  strokeWidth={MARKS.through.stroke}
                />
              )}
            {/* The one deliberately loud element on the surface, spent on the
              only question it is asked under pressure: which one is me — or, in
              the route panel, which one am I being sent to. On a map centred
              on wherever the reader took it, the centre claims nothing and the
              ring goes on the character's own room, if it is in view. */}
            {(focus === 'centre' ? you === node.id : node.here) && (
              <circle
                className="map-you"
                cx={node.x}
                cy={node.y}
                r={tuning().mapRoomRadius + MARKS.you.over}
                strokeWidth={MARKS.you.stroke}
              />
            )}
            {shape(node, kind)}
          </g>
        );
      })}

      {/*
       * The ways out that leave the plane, as controls, beside the rooms that
       * have them. The plane cannot place what is up there (that would draw
       * two rooms in one square and call it a floor plan), so the way is a
       * control that takes the eye there. Each one names where it goes,
       * because *up* is not an answer and *up to Rocky Ledge* is. Drawn after
       * every room so a control is never under a neighbour's shape.
       */}
      {!plain &&
        onLook !== undefined &&
        drawing.nodes.flatMap((node) =>
          (node.away ?? []).map((away) => {
            const press = pressOf(away, node.id, onLook, onTeleport);
            return press === null ? null : (
              <AwayControl
                away={away}
                of={(node.away ?? []).filter((way) => way.kind === away.kind)}
                key={`${node.id}:${away.kind}:${away.to}`}
                node={node}
                press={press}
              />
            );
          })
        )}
      {corpseNodes.map((node) => (
        <CorpseMark key={node.id} ring={MARKS.corpse} scale={corpseScale} x={node.x} y={node.y} />
      ))}
    </>
  );
});

/** What a way out says before it is pressed, and what the press does. */
interface AwayPress {
  where: string;
  take(): void;
}

/**
 * Up and down look; a teleport is the surface's `TeleportPress`, and with
 * none it is not drawn (null).
 */
function pressOf(
  away: MapAway,
  from: RoomId,
  onLook: (away: MapAway) => void,
  onTeleport: TeleportPress | undefined
): AwayPress | null {
  switch (away.kind) {
    case 'up':
      return { where: t('cards.map.away.up', { roomName: away.name }), take: () => onLook(away) };
    case 'down':
      return {
        where: t('cards.map.away.down', { roomName: away.name }),
        take: () => onLook(away)
      };
    case 'teleport':
      return onTeleport === undefined
        ? null
        : { where: teleportTitle(away, onTeleport), take: () => onTeleport.take(away, from) };
    default: {
      const never: never = away.kind;
      return never;
    }
  }
}

/**
 * One way out of a room that the plane cannot draw, as a control.
 *
 * Up sits above the room's right shoulder, down below it, a teleport off its
 * left — fixed places, so two rooms side by side with a way up each read the
 * same way. The glyphs are the chevrons the room wears on every other map and
 * a vortex for a teleport (todo 147), which is the mark the legend keys. A
 * press keeps the caret in the game like every other click on a map.
 *
 * The chevrons take the eye to the level they lead to. A teleport adds
 * itself to the way on the builder's map and plans a route to where it lands
 * on every other. The title says which, because a control that looks like its
 * neighbour and does something else has to say so before it is pressed.
 */
function AwayControl({
  away,
  of,
  node,
  press
}: {
  away: MapAway;
  /** The room's ways of this kind, this one among them, for stacking. */
  of: readonly MapAway[];
  node: MapNode;
  press: AwayPress;
}) {
  const r = tuning().mapRoomRadius;
  const size = away.kind === 'teleport' ? AWAY.vortex : AWAY.size;
  // A teleport sits in the middle of the gap to the west neighbour; several
  // stack down that gap, centred on the room (221 of the 237 rooms with one
  // have only one, measured on gmud.zip by `todo/147-map-teleports-census.mjs`).
  const dx = away.kind === 'teleport' ? -MAP_CELL / 2 : r + AWAY.over;
  const dy =
    away.kind === 'teleport'
      ? (of.indexOf(away) - (of.length - 1) / 2) * (size * 2 + 0.4)
      : (away.kind === 'up' ? -1 : 1) * (AWAY.size + 0.6);
  const x = node.x + dx;
  const y = node.y + dy;
  const { where, take } = press;
  // The price the realm stated, beside the way: a door on the way up is
  // said here, where the corridor's bar would say it on the plane.
  const label = away.obstacle === undefined ? where : `${where} — ${away.obstacle.detail}`;
  return (
    <g
      className="map-away"
      data-gated={away.obstacle === undefined ? undefined : away.obstacle.kind}
      data-kind={away.kind}
      data-room={node.id}
      onClick={(event) => {
        // The room underneath is a control too; a way out is not a click on it.
        event.stopPropagation();
        take();
      }}
      onKeyDown={(event: KeyboardEvent<SVGGElement>) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        take();
      }}
      onMouseDown={keepFocus}
      role="button"
      tabIndex={0}
    >
      <title>{label}</title>
      {/* The hit target: a glyph this small cannot be pointed at. */}
      <circle
        className="map-away-hit"
        cx={x}
        cy={y}
        r={size + (away.kind === 'teleport' ? AWAY.stroke / 2 : AWAY.hit)}
      />
      {away.kind === 'teleport' ? (
        <VortexGlyph size={size} x={x} y={y} />
      ) : (
        <path
          className="map-away-glyph"
          d={
            away.kind === 'up'
              ? `M ${x - AWAY.size} ${y + AWAY.size * 0.5} L ${x} ${y - AWAY.size * 0.6} L ${x + AWAY.size} ${y + AWAY.size * 0.5}`
              : `M ${x - AWAY.size} ${y - AWAY.size * 0.5} L ${x} ${y + AWAY.size * 0.6} L ${x + AWAY.size} ${y - AWAY.size * 0.5}`
          }
          strokeWidth={AWAY.stroke}
        />
      )}
      {/*
       * Something in the way — a door on the stairs, a level the portal
       * wants — is a bar across the glyph, the corridor's own mark for a
       * shut passage, and not a hue alone: §6, and the trap's lesson above.
       */}
      {away.obstacle !== undefined && <GatedBar size={size} x={x} y={y} />}
    </g>
  );
}

/** What a press on a teleport does, said before it is pressed. */
function teleportTitle(away: MapAway, press: TeleportPress): string {
  const params = { command: away.command, roomName: away.name };
  switch (press.means) {
    case 'pick':
      return t('cards.map.away.teleport', params);
    case 'route':
      return t('cards.map.away.teleportRoute', params);
    default: {
      const never: never = press.means;
      return never;
    }
  }
}

/** The bar across a way out with something in it: the door's mark, on the glyph. */
function GatedBar({ size, x, y }: { size: number; x: number; y: number }) {
  return (
    <line
      className="map-away-bar"
      strokeWidth={AWAY.stroke}
      x1={x - size - 0.4}
      x2={x + size + 0.4}
      y1={y}
      y2={y}
    />
  );
}

/**
 * A teleport's mark: a whirling vortex, two arms turning in to a dot (the
 * user, 2026-10-15). The ring with a dot it replaces was chosen because a
 * swirl at the chevrons' size is a smudge; drawn at `AWAY.vortex` the arms
 * stay apart at the densest zoom.
 */
function VortexGlyph({ size, x, y }: { size: number; x: number; y: number }) {
  return (
    <>
      <path className="map-away-glyph" d={vortexArms(x, y, size)} strokeWidth={AWAY.stroke} />
      <circle className="map-away-dot" cx={x} cy={y} r={size * VORTEX_DOT} />
    </>
  );
}

/**
 * The keys themselves, in three groups, whether or not one of them is in view.
 *
 * A legend that gained an entry only when a door was on screen changed the
 * card's height as the character walked, and every control below it moved
 * under the pointer — which is the whole reason the map card is a fixed box.
 * The builder's own rings replace the route and the lap's stops; a key for a
 * mark the picture never makes is a legend to nothing.
 */
function LegendKeys({ builder }: { builder: boolean }) {
  const lairKeys: Array<{ odds: SurvivalLevel | undefined; label: string }> = [
    { odds: 'safe', label: t('cards.map.legendLairSafe') },
    { odds: 'risky', label: t('cards.map.legendLairRisky') },
    { odds: 'deadly', label: t('cards.map.legendLairDeadly') },
    { odds: undefined, label: t('cards.map.legendLair') }
  ];
  return (
    <>
      <span className="map-legend-group">{t('cards.map.legendGroupHere')}</span>
      <span data-kind="here">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <circle className="map-you" cx="0" cy="0" r="5.2" />
          <rect className="map-shape" height="6" rx="1.1" width="6" x="-3" y="-3" />
        </svg>
        {t('cards.map.legendYou')}
      </span>
      {!builder && (
        <>
          <span data-kind="corpse">
            <CorpseKey />
            {t('cards.map.legendCorpse')}
          </span>
          <span data-kind="route">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <g className="map-trail">
                <line x1="-5" x2="5" y1="0" y2="0" />
                <polygon
                  className="map-trail-arrow"
                  points={arrowAt({ x1: -5, y1: 0, x2: 5, y2: 0 }, 2.4)}
                />
              </g>
              <circle className="map-onroute" cx="0" cy="0" r="4.6" />
              <rect className="map-shape" height="6" rx="1.1" width="6" x="-3" y="-3" />
            </svg>
            {t('cards.map.legendRoute')}
          </span>
          <span data-kind="stop">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <circle className="map-stop" cx="0" cy="0" r="5.2" />
              <rect className="map-shape" height="6" rx="1.1" width="6" x="-3" y="-3" />
            </svg>
            {t('cards.map.legendStop')}
          </span>
        </>
      )}
      {builder && (
        <>
          <span data-kind="start">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <circle className="map-start" cx="0" cy="0" r="5.2" />
              <rect className="map-shape" height="6" rx="1.1" width="6" x="-3" y="-3" />
            </svg>
            {t('cards.map.legendStart')}
          </span>
          <span data-kind="pick">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <circle className="map-pick" cx="0" cy="0" r="4.8" />
              <rect className="map-shape" height="6" rx="1.1" width="6" x="-3" y="-3" />
            </svg>
            {t('cards.map.legendPick')}
          </span>
          <span data-kind="through">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <g className="map-trail">
                <line x1="-5" x2="5" y1="0" y2="0" />
                <polygon
                  className="map-trail-arrow"
                  points={arrowAt({ x1: -5, y1: 0, x2: 5, y2: 0 }, 2.4)}
                />
              </g>
              <circle className="map-through" cx="0" cy="0" r="4.8" />
              <rect className="map-shape" height="6" rx="1.1" width="6" x="-3" y="-3" />
            </svg>
            {t('cards.map.legendThrough')}
          </span>
          {/* The way doubling back over itself: the one thing a lap does that a route does not. */}
          <span data-kind="again">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <g className="map-trail" data-band="1">
                <line x1="-5" x2="5" y1="0" y2="0" />
                <polygon
                  className="map-trail-arrow"
                  points={arrowAt({ x1: -5, y1: 0, x2: 5, y2: 0 }, 2.4)}
                />
              </g>
            </svg>
            {t('cards.map.legendAgain')}
          </span>
        </>
      )}
      <span className="map-legend-group">{t('cards.map.legendGroupRooms')}</span>
      <span data-kind="find">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <rect className="map-shape" height="6" rx="1.1" width="6" x="-3" y="-3" />
          <circle className="map-find" cx="3" cy="-3" r="1.6" />
        </svg>
        {t('cards.map.legendFind')}
      </span>
      <span data-kind="safe">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <rect className="map-shape" height="6" rx="1.1" width="6" x="-3" y="-3" />
          <circle className="map-safe" cx="-3" cy="3" r="1.6" />
        </svg>
        {t('cards.map.legendSafe')}
      </span>
      <span data-kind="shop">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <circle className="map-shape" cx="0" cy="0" r="3" />
        </svg>
        {t('cards.map.legendShop')}
      </span>
      <span data-kind="bank">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <circle className="map-shape" cx="0" cy="0" r="3.4" />
          <text className="map-bank" textAnchor="middle" x="0" y="1.5">
            $
          </text>
        </svg>
        {t('cards.map.legendBank')}
      </span>
      {/* A lair by how its fight goes for this character (todo 03); grey is not yet run. */}
      {lairKeys.map(({ odds, label }) => (
        <span data-kind="lair" data-odds={odds} key={label}>
          <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
            <polygon className="map-shape" points="0,-3.6 3.6,0 0,3.6 -3.6,0" />
          </svg>
          {label}
        </span>
      ))}
      <span className="map-legend-group">{t('cards.map.legendGroupWays')}</span>
      {/* The chevrons where the controls sit beside the room, so the key looks like the thing it names. */}
      <span data-kind="look">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <rect className="map-shape" height="6" rx="1.1" width="6" x="-5" y="-3" />
          <g className="map-away">
            <path className="map-away-glyph" d="M 2 -1.2 L 3.6 -3 L 5.2 -1.2" strokeWidth="0.8" />
            <path className="map-away-glyph" d="M 2 1.2 L 3.6 3 L 5.2 1.2" strokeWidth="0.8" />
          </g>
        </svg>
        {t('cards.map.legendLook')}
      </span>
      {/* A teleport, on every map since todo 147. */}
      <span data-kind="teleport">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <g className="map-away">
            <VortexGlyph size={4.4} x={0} y={0} />
          </g>
        </svg>
        {t('cards.map.legendTeleport')}
      </span>
      <span data-kind="gated">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <g className="map-away" data-gated="door">
            <path className="map-away-glyph" d="M -3.4 1.7 L 0 -2.4 L 3.4 1.7" strokeWidth="0.8" />
            <GatedBar size={3.4} x={0} y={1.2} />
          </g>
        </svg>
        {t('cards.map.legendGated')}
      </span>
      <span data-kind="door">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <g className="map-blocks">
            <line x1="-4" x2="4" y1="0" y2="0" />
            <line data-kind="door" x1="0" x2="0" y1="-3.4" y2="3.4" />
          </g>
        </svg>
        {t('cards.map.legendShut')}
      </span>
      <span data-kind="trap">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <g className="map-blocks">
            <line x1="-5" x2="5" y1="1" y2="1" />
          </g>
          {/* Scaled up to the key's 12-unit box, the way the door's bar is. */}
          <polygon className="map-trap" points={trapPoints(0, 0.6, 2.2)} />
        </svg>
        {t('cards.map.legendTrap')}
      </span>
    </>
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
  layout = DEFAULT_MAP_LEGEND
}: { builder?: boolean; plain?: boolean; layout?: MapLegendLayout } = {}) {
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
        <LegendKeys builder={builder} />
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
          <LegendKeys builder={builder} />
        </Popup>
      )}
    </div>
  );
}

export default memo(MapPlan);
