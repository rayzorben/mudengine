/**
 * A local map, laid out.
 *
 * The realm data has no coordinates — only which exit leads where — so a map
 * has to be *derived* by walking directions outward from where the character is
 * standing, which is what every MUD mapper has always done. The result is a
 * grid position per room, in cells, relative to the centre.
 *
 * Dependency-free: the main process lays it out because it owns the graph, the
 * renderer draws it — and `layoutMap` below is here rather than beside the card
 * because it is a pure function of the layout, and a renderer test that reached
 * into `src/main` to build one would be crossing a boundary the project keeps
 * on purpose.
 */
import type { SurvivalLevel } from './survival';
import { OPPOSITE, type Direction, type MapObstacle, type RoomId, type ShopKind } from './world';

export type { MapObstacle };

/** How a room leaves the plane. `null` when it does not. */
export type Vertical = 'up' | 'down' | 'both' | null;

/**
 * A way out of a room that the plane cannot draw as a corridor: up, down, or
 * a scripted teleport.
 *
 * The map places rooms by compass direction and joins the ones it placed, so
 * a way that leaves the plane has always been a *mark* on the room — the
 * chevrons — and never something a reader could act on: the room above was
 * not on the picture and nothing said which room it was. The loop builder
 * needs exactly that answer, because *route me up from here* is a click on
 * the way up, and a click has to name where it goes. So each of these
 * carries its destination, the realm's name for it and the command that
 * takes it, composed where the realm data lives (`localMap`).
 *
 * `command` is what a walker would send — `u`, `d`, or the portal's own
 * phrase (`go vortex`). A vertical exit with a `Text:` instruction carries
 * that phrase rather than the bare direction, for the reason `RouteStep.
 * command` does: the direction does not work there.
 */
export interface MapAway {
  kind: 'up' | 'down' | 'teleport';
  to: RoomId;
  name: string;
  command: string;
  /**
   * What stands in the way, when the realm says something does — a door on
   * the way up, a level a portal wants. A way out offered as a plain control
   * with the price the realm already stated thrown away would be the map
   * saying "up" about a door the character cannot open.
   */
  obstacle?: MapObstacle;
}

export interface MapCell {
  id: RoomId;
  name: string;
  /** Cells east of the centre. Negative is west. */
  gx: number;
  /** Cells south of the centre. Negative is north. */
  gy: number;
  /** Directions the realm data gives this room, each drawn as a way out. */
  exits: Direction[];
  /**
   * The room each exit leads to, which is what a corridor is drawn by: the
   * square an exit points at can hold a room it does not lead to. An exit
   * whose cast scatters is absent, since it reaches no particular room, as is
   * one into a room the realm lacks.
   */
  to: Partial<Record<Direction, RoomId>>;
  /** What stands in the way, per direction. Absent where the way is open. */
  blocked?: Partial<Record<Direction, MapObstacle>>;
  /**
   * The ways out that leave the plane, with where each one lands. Absent
   * when there are none, which is most rooms. See {@link MapAway}.
   */
  away?: MapAway[];
  /**
   * Which way this room leaves the plane, if it does.
   *
   * Not a boolean: a room with only a way down was drawn with an arrow pointing
   * up, which is a map telling you the opposite of the truth. Plenty of rooms
   * have both.
   */
  vertical: Vertical;
  shop: boolean;
  /**
   * What kind of place the shop is, when the realm says. A bank is drawn
   * differently from a shop — it is where the money is, not where it goes —
   * and the map is read for exactly that at a glance.
   */
  place?: ShopKind;
  lair: boolean;
  /**
   * A lair's fight for this character rested, as its level (todo 03): green
   * safe, yellow risky, red almost certainly not survivable. Absent while it
   * has not been run, or cannot be.
   */
  lairOdds?: SurvivalLevel;
  /** Protected in the realm data (`WorldRoom.safe`, todo 87). Absent is unknown. */
  safe?: true;
  /** The boss the realm places here (`MapBoss`). Absent for a room with none. */
  boss?: MapBoss;
  /**
   * When this character last killed that boss, ms since the epoch, from its
   * fight log; sent with each answer (`MapPiece.kills`) since it moves. Absent
   * for no kill on record.
   */
  bossKilled?: number;
  /** MegaMUD's goto-list folder for this room (`RoomNickname.area`), the map's name for its area. */
  areaName?: string;
}

/**
 * A monster the realm places in a room (`Rooms.NPC`) with a respawn clock of
 * its own and no shop: a boss. The clock runs from its kill.
 */
export interface MapBoss {
  name: string;
  regenHours: number;
}

export interface LocalMap {
  centre: RoomId | null;
  cells: MapCell[];
  /**
   * Rooms reached but not placed: the cell was already taken, or the region
   * passed `world.mapCells`. Counted over the whole region.
   *
   * A MUD is not Euclidean: two exits can lead to the same place, and a corridor
   * can bend back over itself. The map is a projection, and the card says how
   * much it could not show.
   */
  dropped: number;
  /**
   * Rooms placed in the whole flat region, whether or not they are in
   * `cells`: what the card counts, on the same footing as `dropped`.
   */
  placed: number;
  /**
   * How far the whole flat region reaches from the centre, in cells, whether
   * or not its rooms are in `cells`: the answer carries only the asked window
   * (`MapWindow`), and the pan and the fit need to know how far the map goes
   * before they have those rooms.
   */
  extent: MapWindow;
}

/**
 * A rectangle of the flat map in cells from the centre room, edges included:
 * what a window asks main to decorate and send (todo 130).
 */
export interface MapWindow {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** The centre room's own cell, which is all an empty map reaches. */
export const NO_EXTENT: MapWindow = Object.freeze({ minX: 0, maxX: 0, minY: 0, maxY: 0 });

export const EMPTY_MAP: LocalMap = {
  centre: null,
  cells: [],
  dropped: 0,
  placed: 0,
  extent: NO_EXTENT
};

/** A window off the wire: whole cells, each minimum at or under its maximum, or null. */
export function asMapWindow(value: unknown): MapWindow | null {
  if (typeof value !== 'object' || value === null) return null;
  const { minX, maxX, minY, maxY } = value as Record<string, unknown>;
  const whole = [minX, maxX, minY, maxY].every((edge) => Number.isSafeInteger(edge));
  if (!whole) return null;
  const window = { minX, maxX, minY, maxY } as MapWindow;
  if (window.minX > window.maxX || window.minY > window.maxY) return null;
  return window;
}

/** How a surface asks for the map round a room, decorated inside `area` (`keptCellsLoader`). */
export type MapLoader = (map: number, room: number, area: MapWindow) => Promise<LocalMap>;

/** Whether `inner` lies wholly inside `outer`, edges included. */
export function windowContains(outer: MapWindow, inner: MapWindow): boolean {
  return (
    inner.minX >= outer.minX &&
    inner.maxX <= outer.maxX &&
    inner.minY >= outer.minY &&
    inner.maxY <= outer.maxY
  );
}

/** Whether a cell lies inside a window, edges included. */
export function inWindow(window: MapWindow, gx: number, gy: number): boolean {
  return gx >= window.minX && gx <= window.maxX && gy >= window.minY && gy <= window.maxY;
}

/** How a direction moves the pen, in cells. */
export const STEP: Record<Direction, { dx: number; dy: number } | null> = {
  n: { dx: 0, dy: -1 },
  s: { dx: 0, dy: 1 },
  e: { dx: 1, dy: 0 },
  w: { dx: -1, dy: 0 },
  ne: { dx: 1, dy: -1 },
  nw: { dx: -1, dy: -1 },
  se: { dx: 1, dy: 1 },
  sw: { dx: -1, dy: 1 },
  // Up and down leave the plane. A map that placed them on it would draw two
  // different rooms in one square and call it a floor plan.
  u: null,
  d: null
};

/**
 * Turns a laid-out map into something drawable, in map units.
 *
 * The map is drawn as vector shapes rather than as characters. That was the
 * other way round to begin with, on the argument that the game lays its own
 * maps out in character cells — but this map is not the game's. It is *derived*
 * from the realm data by the client, and nothing about it ever crosses the
 * wire, so the character-cell rule that governs the console does not reach it.
 * It is chrome, and chrome follows the design language: tonal fills, a themed
 * palette, and shapes that can say "shop" without spending a glyph on it.
 *
 * Emitted in abstract units with the origin at the top-left of the extent; the
 * card scales them with a viewBox, so nothing here needs to know how large the
 * card is.
 */

/** Distance between neighbouring rooms. Rooms are drawn much smaller. */
export const MAP_CELL = 10;

/**
 * What the map is drawn at until somebody moves the density slider: festus's
 * setting, which ships (user, 2026-10-06).
 *
 * A fraction rather than a room count, because what the slider actually
 * chooses is *how small a room may be drawn* — the count still comes from the
 * card's own measured box, so a map dragged twice as big still shows more of
 * the realm at every setting. See `roomPixelsFor`; the wheel may go past the
 * dense end, down to `view.mapRoomPixelsFloor`.
 */
export const DEFAULT_MAP_DENSITY = 0.79;

/**
 * Where a map's key is drawn (user, 2026-10-21): `key` is a chip in the
 * picture's corner that opens the key over it, so the picture takes the whole
 * box; `column` lists every key beside the picture. A card setting of the Map
 * card, read by every surface that card draws.
 */
export const MAP_LEGENDS = ['key', 'column'] as const;
export type MapLegendLayout = (typeof MAP_LEGENDS)[number];
export const DEFAULT_MAP_LEGEND: MapLegendLayout = 'key';
export function isMapLegendLayout(value: unknown): value is MapLegendLayout {
  return typeof value === 'string' && (MAP_LEGENDS as readonly string[]).includes(value);
}

/**
 * How many pixels one room may have, at this density.
 *
 * The slider's two ends are the tuning file's (`view.mapRoomPixelsSparse` and
 * `mapRoomPixelsDense`) and are chosen so that a **rail-sized** card spans the
 * 5×5 to 20×20 the request asked for — that is the card the setting is about,
 * and a float shows correspondingly more at every setting, which is the
 * behaviour it already had and which nothing here takes away.
 *
 * `0` is the least dense end and `1` the most, which is the direction a slider
 * labelled *density* reads. Out-of-range values are clamped rather than
 * refused: this comes out of `localStorage`, and a map that drew nothing
 * because a stored fraction was 1.2 would be a card broken by its own history.
 *
 * Pure and here rather than beside the card, for `layoutMap`'s reason: it is
 * a function of the layout with edge cases worth testing, and the suite runs
 * with no DOM. How many rooms then fit is the window's question
 * (`windowForView`, in the renderer), measured from the laid-out box.
 */
export function roomPixelsFor(density: number, sparse: number, dense: number): number {
  const at = Number.isFinite(density) ? Math.max(0, Math.min(1, density)) : DEFAULT_MAP_DENSITY;
  return sparse + at * (dense - sparse);
}

/** What a room is, for choosing its shape and colour. First match wins. */
export type RoomKind = 'here' | 'lair' | 'bank' | 'shop' | 'stairs' | 'room';

export interface MapNode {
  id: RoomId;
  name: string;
  x: number;
  y: number;
  kind: RoomKind;
  /** True for the room the character is standing in. */
  here: boolean;
  /** The off-plane ways out, drawn as controls beside the room. */
  away?: MapAway[];
  /** A lair's level, carried from `MapCell.lairOdds`. */
  odds?: SurvivalLevel;
  /** Carried from `MapCell.safe`. */
  safe?: true;
  /**
   * Every way out on the plane, drawn or not: the exit compass draws one ray
   * each, so an exit into a room the window has not placed still shows.
   */
  exits: readonly Direction[];
  /** What kind of place the shop is, carried from `MapCell.place`. */
  place?: ShopKind;
  /** Carried from `MapCell.boss` and `MapCell.bossKilled`. */
  boss?: MapBoss;
  bossKilled?: number;
  /** Carried from `MapCell.areaName`. */
  areaName?: string;
}

/** A corridor between two rooms the map is showing. */
export interface MapLink {
  /**
   * The two rooms it joins.
   *
   * Coordinates alone were enough while a corridor was only ever drawn, and
   * are not enough to answer *is the route walking along this one* — which is
   * a question about rooms. Unordered: `layoutMap` draws one line per pair, so
   * which end is which says nothing about direction.
   */
  from: RoomId;
  to: RoomId;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /**
   * The exit of `from` the corridor is, and the exit of `to` that leads back
   * along it, absent for a one-way passage. Which ray of each room the
   * corridor leaves by, since a bent one is not drawn the way its exits run.
   */
  way: Direction;
  back?: Direction;
  /**
   * What stands in the way, if anything.
   *
   * Drawn on the corridor rather than on either room, because a door belongs to
   * the passage: the rooms on both sides are ordinary.
   */
  obstacle?: MapObstacle;
  /**
   * The two rooms are joined and the far one does not sit the way the exit
   * runs: the realm is not flat, and this is where the placement gave. Drawn
   * as a line between them all the same, in its own stroke. A far room that
   * sits further along the exit's own way is a longer corridor, unmarked.
   */
  bent?: true;
}

/**
 * How many cells apart two joined rooms may sit and still have their corridor
 * drawn, where the placement did not set them side by side. Of those pairs in
 * MajorMUD, 2,560 are within three cells and 2,444 are further, up to the
 * width of the region. A line that long crosses rooms it has nothing to do
 * with, so the exit keeps its ray and gets no corridor.
 */
export const MAP_CORRIDOR_CELLS = 3;

/**
 * Whether a straight line between two cells runs over a room placed between
 * them: only a line along a row, a column or a diagonal passes through the
 * middle of a square.
 */
function crossesRoom(
  taken: ReadonlySet<string>,
  from: { gx: number; gy: number },
  dx: number,
  dy: number
): boolean {
  if (dx !== 0 && dy !== 0 && Math.abs(dx) !== Math.abs(dy)) return false;
  const cells = Math.max(Math.abs(dx), Math.abs(dy));
  for (let step = 1; step < cells; step += 1) {
    if (taken.has(`${from.gx + Math.sign(dx) * step},${from.gy + Math.sign(dy) * step}`))
      return true;
  }
  return false;
}

export interface MapDrawing {
  nodes: MapNode[];
  links: MapLink[];
  /** Extent in map units, for the viewBox. */
  width: number;
  height: number;
}

function kindOf(cell: MapCell, here: boolean): RoomKind {
  if (here) return 'here';
  if (cell.lair) return 'lair';
  if (cell.place === 'bank') return 'bank';
  if (cell.shop) return 'shop';
  if (cell.vertical !== null) return 'stairs';
  return 'room';
}

export function layoutMap(map: LocalMap): MapDrawing {
  if (map.cells.length === 0) return { nodes: [], links: [], width: 0, height: 0 };

  const minX = Math.min(...map.cells.map((cell) => cell.gx));
  const maxX = Math.max(...map.cells.map((cell) => cell.gx));
  const minY = Math.min(...map.cells.map((cell) => cell.gy));
  const maxY = Math.max(...map.cells.map((cell) => cell.gy));

  const at = (cell: { gx: number; gy: number }) => ({
    x: (cell.gx - minX) * MAP_CELL,
    y: (cell.gy - minY) * MAP_CELL
  });

  const cellOf = new Map(map.cells.map((cell) => [cell.id, cell]));
  const taken = new Set(map.cells.map((cell) => `${cell.gx},${cell.gy}`));
  const links: MapLink[] = [];
  const seen = new Set<string>();

  for (const cell of map.cells) {
    for (const direction of cell.exits) {
      const step = STEP[direction];
      // Up and down are not on this plane; the room's own mark says so instead.
      if (!step) continue;
      // Only join rooms the map actually shows, and only the room the exit
      // leads to: the square it points at can hold another room, placed there
      // by a nearer way, and a line to that one is a passage nobody can walk.
      const leads = cell.to[direction];
      const neighbour = leads === undefined || leads === cell.id ? undefined : cellOf.get(leads);
      if (!neighbour) continue;
      const dx = neighbour.gx - cell.gx;
      const dy = neighbour.gy - cell.gy;
      const apart = Math.max(Math.abs(dx), Math.abs(dy));
      // Further along the way the exit runs is a longer corridor; any other way is a bent one.
      const bent = dx !== step.dx * apart || dy !== step.dy * apart;
      if (apart > 1 && (apart > MAP_CORRIDOR_CELLS || crossesRoom(taken, cell, dx, dy))) continue;

      // One line per pair. Exits are usually reciprocal, and drawing both would
      // stack two strokes and read heavier than a one-way passage beside it.
      const key = pairKey(cell.id, neighbour.id);
      if (seen.has(key)) continue;
      seen.add(key);

      const from = at(cell);
      const to = at(neighbour);
      // The far room's way back: the opposite exit where that leads here, else any that does.
      const opposite = OPPOSITE[direction];
      const back =
        neighbour.to[opposite] === cell.id
          ? opposite
          : neighbour.exits.find((exit) => neighbour.to[exit] === cell.id);
      const obstacle =
        cell.blocked?.[direction] ??
        // The far side may describe the same doorway when this side does not.
        (back === undefined ? undefined : neighbour.blocked?.[back]);
      links.push({
        from: cell.id,
        to: neighbour.id,
        x1: from.x,
        y1: from.y,
        x2: to.x,
        y2: to.y,
        way: direction,
        ...(back === undefined ? {} : { back }),
        ...(obstacle ? { obstacle } : {}),
        ...(bent ? { bent: true as const } : {})
      });
    }
  }

  const nodes = map.cells.map((cell) => {
    const here = cell.id === map.centre;
    return {
      id: cell.id,
      name: cell.name,
      ...at(cell),
      kind: kindOf(cell, here),
      here,
      ...(cell.away && cell.away.length > 0 ? { away: cell.away } : {}),
      ...(cell.lairOdds === undefined ? {} : { odds: cell.lairOdds }),
      ...(cell.safe === true ? { safe: true as const } : {}),
      exits: cell.exits.filter((direction) => STEP[direction] !== null),
      ...(cell.place === undefined ? {} : { place: cell.place }),
      ...(cell.boss === undefined ? {} : { boss: cell.boss }),
      ...(cell.bossKilled === undefined ? {} : { bossKilled: cell.bossKilled }),
      ...(cell.areaName === undefined ? {} : { areaName: cell.areaName })
    };
  });

  return {
    nodes,
    links,
    width: (maxX - minX) * MAP_CELL,
    height: (maxY - minY) * MAP_CELL
  };
}

/**
 * A route drawn over a map: which corridors it runs along, and which rooms it
 * has still to reach.
 *
 * Everything here is *remaining* — the walker publishes only the part of the
 * route it has not walked yet (`WalkProgress.path`), so a room comes off the
 * drawing when the step into it is confirmed rather than the renderer having
 * to work out which are behind.
 */
/**
 * One corridor of the way, oriented the way it is walked.
 *
 * `x1,y1` is where the step starts and `x2,y2` where it ends — which is **not**
 * necessarily the drawing's own order for that link. A corridor is stored once,
 * from whichever end the layout reached first, and a lap that comes back along
 * it walks it the other way; drawing the arrow off the link's own coordinates
 * would point half the lap backwards.
 */
export interface MapTrailLeg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /**
   * Which colour band this leg is drawn in — 0 for the first pass over fresh
   * corridors, one higher each time the way starts doubling back over ground
   * it has already covered.
   */
  band: number;
}

export interface MapTrail {
  /** The corridors the route runs along, in the order it walks them. */
  legs: MapTrailLeg[];
  /** Rooms the route has still to enter that the map is showing. */
  rooms: ReadonlySet<RoomId>;
  /** Loop stops still owed this lap that the map is showing. */
  stops: ReadonlySet<RoomId>;
}

/** Nothing planned. A constant so a card with no route re-renders no differently. */
export const NO_TRAIL: MapTrail = { legs: [], rooms: new Set(), stops: new Set() };

/**
 * The part of a route and a lap that this map can actually show.
 *
 * Two rules, both about refusing to draw what the picture does not support:
 *
 * - **A leg is drawn only where the map already draws that corridor.** A route
 *   runs through rooms the map may have dropped (a MUD is not Euclidean, and
 *   `layoutMap` places what it can), and joining two placed-but-unjoined rooms
 *   with a straight line would invent a passage between them. Matching against
 *   the drawing's own links also means the route is drawn on top of the
 *   corridor it walks, exactly, rather than beside it.
 * - **The room the character is standing in is not one of the route's rooms.**
 *   It is the line's anchor — `path` opens with it so the leg out of it has
 *   two ends — and it is already the loudest thing on the map. Tinting it as
 *   somewhere still to go would say the character has not arrived where it is.
 *
 * Pure and here rather than beside the card, for `layoutMap`'s reason: it is a
 * function of the layout, it has edge cases worth testing, and the suite runs
 * with no DOM.
 */
export function trailOf(
  drawing: MapDrawing,
  path: readonly RoomId[],
  stops: readonly RoomId[],
  bands = 1
): MapTrail {
  const shown = new Set(drawing.nodes.map((node) => node.id));
  const corridors = corridorsOf(drawing);

  const legs: MapTrail['legs'] = [];
  /*
   * A lap that comes back the way it went draws one line over another, and the
   * picture then says a corridor is on the way rather than on the way *twice*
   * — which is precisely what somebody building a loop is looking at the map
   * to check.
   *
   * So the way changes colour when it starts covering ground it has already
   * covered, and keeps the new colour going forward.
   *
   * **On the rising edge, not per repeated corridor.** Walking back down a
   * five-room corridor is five repeats, and bumping at each would spend every
   * band before the lap had crossed itself once. What is worth marking is the
   * moment the way *starts* doubling back; the legs after it, new or not, are
   * the same pass and stay the same colour until it doubles back again.
   *
   * **Counted over the corridors the map actually draws.** A route runs
   * through rooms the layout may have dropped, and a band that changed for an
   * invisible repeat would be a colour change with nothing on screen to
   * explain it. The band is a property of the picture, so it is decided by the
   * picture.
   */
  const walked = new Set<string>();
  const ceiling = Math.max(1, Math.floor(bands)) - 1;
  let band = 0;
  let doublingBack = false;
  for (let index = 1; index < path.length; index += 1) {
    const from = path[index - 1]!;
    const to = path[index]!;
    const key = pairKey(from, to);
    const link = corridorBetween(corridors, from, to);
    if (link === undefined) continue;

    const again = walked.has(key);
    if (again && !doublingBack) band = Math.min(band + 1, ceiling);
    doublingBack = again;
    walked.add(key);

    // Oriented by travel rather than by the link's own ends, so the arrow on
    // it points the way the character goes. See `MapTrailLeg`.
    const forward = link.from === from;
    legs.push({
      x1: forward ? link.x1 : link.x2,
      y1: forward ? link.y1 : link.y2,
      x2: forward ? link.x2 : link.x1,
      y2: forward ? link.y2 : link.y1,
      band
    });
  }

  return {
    legs,
    // From index 1: the first entry is where the character already is.
    rooms: new Set(path.slice(1).filter((room) => shown.has(room))),
    stops: new Set(stops.filter((room) => shown.has(room)))
  };
}

/**
 * The corridors a drawing joins, looked up by `corridorBetween`. The one
 * answer to whether the map draws a step as a line: the trail reads it, and
 * so does the route preview's paging (`pagesOf`).
 */
export function corridorsOf(drawing: MapDrawing): ReadonlyMap<string, MapLink> {
  return new Map(drawing.links.map((link) => [pairKey(link.from, link.to), link]));
}

/** The corridor between two rooms, whichever end it is named from, if drawn. */
export function corridorBetween(
  corridors: ReadonlyMap<string, MapLink>,
  from: RoomId,
  to: RoomId
): MapLink | undefined {
  return corridors.get(pairKey(from, to));
}

/** One key for a corridor whichever end it is named from. */
export function pairKey(from: RoomId, to: RoomId): string {
  return from < to ? `${from}|${to}` : `${to}|${from}`;
}
