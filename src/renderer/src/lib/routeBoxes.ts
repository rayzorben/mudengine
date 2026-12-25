/**
 * Where the route panel's map puts each box of a way (`RouteBox`, cut in
 * main), in pixels: left to right in walking order, floors joined by ways up
 * and down stacked flat in one box. Rooms are drawn as large as lets the most
 * be seen (`fitBoxes`); a box too tall at the least size goes on in the next,
 * each holding as many floors as fit. Pure, so the placing can be asserted
 * without a DOM. See `mudengine-ui` › `parts/map.md` › *The route panel's map*.
 */
import { areaWord, mostOf } from '@shared/areas';
import type { MapCell, MapWindow } from '@shared/map';
import { spanOf, type BoxFloor, type BoxRun, type RouteBox } from '@shared/routeBoxes';
import { isJump } from '@shared/routeLegs';
import type { RoomId, RouteStep } from '@shared/world';
import type { Box } from './mapView';

/** The boxes' own measures, in pixels at any zoom; the stylesheet reads them off the elements. */
export const BOX = {
  /** The box's heading, and a floor's name bar. */
  head: 30,
  title: 20,
  pad: 12,
  /** Between two boxes: room for the command that leads on, or for a line carrying on. */
  gutter: 128,
  carry: 56,
  /** Between two floors, for the stairs' arrows; and between two side by side. */
  stairs: 38,
  beside: 18,
  /** Left of the box a page starts on. */
  edge: 8,
  /** The least width that holds a name: a character of the heading's face and of a name bar's. */
  headChar: 7.6,
  headRest: 122,
  titleChar: 6.7,
  titleRest: 16
} as const;

/** Rooms of map kept round the way in a box on its own, at least. */
const LEAST_MARGIN = 1;
/** And beside it in a stacked box, at most: the floors want the width. */
const STACK_MARGIN = 2;

/** How a box is come into. */
export type BoxEntry = 'start' | 'command' | 'up' | 'down' | 'carry';

/** A box as it is drawn: main's, or a part of one cut to fit. */
export interface DrawnBox {
  entry: BoxEntry;
  /** The command typed to come in; null for a start or a line carrying on. */
  command: string | null;
  floors: BoxFloor[];
  /** The steps it holds, by how far into the way its first and last rooms are. */
  from: number;
  to: number;
  name: string;
}

export interface PlacedFloor {
  floor: BoxFloor;
  /** The cells drawn. */
  window: MapWindow;
  /** Its name bar's words; null in a box of one floor. */
  title: string | null;
  /** The picture, on the strip. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The panel the picture and its name bar sit in. */
  panel: { x: number; y: number; width: number; height: number };
}

export interface PlacedBox {
  box: DrawnBox;
  x: number;
  y: number;
  width: number;
  height: number;
  floors: PlacedFloor[];
}

/** The boxes side by side at one size of room. */
export interface Strip {
  /** Pixels a room gets. */
  scale: number;
  width: number;
  height: number;
  boxes: PlacedBox[];
}

/** What a strip is laid out from: the boxes as cut, the size that fits, and the map shown round the way. */
export interface BoxPlan {
  boxes: DrawnBox[];
  scale: number;
  margin: number;
}

const columns = (window: MapWindow): number => window.maxX - window.minX + 1;
const rowsOf = (window: MapWindow): number => window.maxY - window.minY + 1;

/** The rooms of a floor's runs with the step each is reached at, in walking order. */
function reached(floor: BoxFloor): Array<{ room: RoomId; step: number }> {
  return floor.runs.flatMap((run) => run.rooms.map((room, at) => ({ room, step: run.from + at })));
}

/** The commonest name of the rooms the way walks on these floors, each counted once. */
export function nameOfFloors(floors: readonly BoxFloor[]): string {
  const words = floors.flatMap((floor) => {
    const walked = new Set(floor.runs.flatMap((run) => run.rooms));
    return floor.map.cells.filter((cell) => walked.has(cell.id));
  });
  return mostOf(words.map((cell) => cell.areaName ?? areaWord(cell.name))) ?? words[0]?.name ?? '';
}

/** Each floor's name, numbered in walking order where more than one has it. */
export function floorNames(floors: readonly BoxFloor[]): string[] {
  const names = floors.map((floor) => nameOfFloors([floor]));
  return names.map((name, at) => {
    const same = names.flatMap((other, index) => (other === name ? [index] : []));
    return same.length > 1 ? `${name} ${same.indexOf(at) + 1}` : name;
  });
}

const boxOf = (entry: BoxEntry, command: string | null, floors: BoxFloor[]): DrawnBox => {
  const steps = floors.flatMap((floor) => reached(floor).map(({ step }) => step));
  return {
    entry,
    command,
    floors,
    from: Math.min(...steps),
    to: Math.max(...steps),
    name: nameOfFloors(floors)
  };
};

const levelsOf = (floors: readonly BoxFloor[]): number[] =>
  [...new Set(floors.map((floor) => floor.level))].sort((a, b) => b - a);

/** The rooms a box is high: the tallest floor of each level. */
const roomsHigh = (floors: readonly BoxFloor[]): number =>
  levelsOf(floors).reduce(
    (sum, level) =>
      sum +
      Math.max(
        ...floors.filter((floor) => floor.level === level).map((floor) => rowsOf(floor.walked))
      ),
    0
  );

/** The pixels of a box's height that are not rooms. */
const around = (levels: number): number =>
  BOX.head + BOX.pad * 2 + (levels - 1) * BOX.stairs + (levels > 1 ? levels * BOX.title : 0);

/** The height a box needs with a room at `scale`, the least of map round it included. */
function heightAt(floors: readonly BoxFloor[], scale: number): number {
  const levels = levelsOf(floors).length;
  const spare = levels > 1 ? 0 : LEAST_MARGIN * 2;
  return around(levels) + (roomsHigh(floors) + spare) * scale;
}

/** A floor with only these runs of the way on it. */
const walking = (floor: BoxFloor, runs: BoxRun[]): BoxFloor => ({
  ...floor,
  runs,
  walked: spanOf(floor.map, new Set(runs.flatMap((run) => run.rooms))) ?? floor.walked
});

/** One floor cut wherever the way on it grows taller than the box; each part starts in the last one's room. */
function cutTall(floor: BoxFloor, scale: number, height: number): BoxFloor[] {
  const parts: BoxFloor[] = [];
  let runs: BoxRun[] = [];
  for (const { room, step } of reached(floor)) {
    const open = runs.at(-1);
    const last = open === undefined ? undefined : open.from + open.rooms.length - 1;
    const wider =
      open !== undefined && last === step - 1
        ? [...runs.slice(0, -1), { from: open.from, rooms: [...open.rooms, room] }]
        : [...runs, { from: step, rooms: [room] }];
    if (open === undefined || heightAt([walking(floor, wider)], scale) <= height) {
      runs = wider;
      continue;
    }
    parts.push(walking(floor, runs));
    const carried = open.rooms.at(-1)!;
    // A line cut at the map's edge has its room twice, at one step.
    runs =
      last === step - 1
        ? [{ from: last, rooms: [carried, room] }]
        : [{ from: step, rooms: [room] }];
  }
  if (runs.length > 0) parts.push(walking(floor, runs));
  return parts;
}

/** A stretch of the way on one floor of a box, and what comes into it. */
interface Visit {
  floor: BoxFloor;
  runs: BoxRun[];
  entry: BoxEntry;
  command: string | null;
}

/** Each time the way is on a floor of a box, in the order walked; a floor too tall alone is in parts. */
function visitsOf(
  { floors }: RouteBox,
  into: Pick<Visit, 'entry' | 'command'>,
  steps: readonly RouteStep[],
  scale: number,
  height: number
): Visit[] {
  const stays: Array<Pick<Visit, 'floor' | 'runs'>> = [];
  const runs = floors.flatMap((floor) => floor.runs.map((run) => ({ floor, run })));
  for (const { floor, run } of runs.sort((a, b) => a.run.from - b.run.from)) {
    const last = stays.at(-1);
    if (last?.floor === floor) last.runs.push(run);
    else stays.push({ floor, runs: [run] });
  }
  return stays.flatMap(({ floor, runs: walked }, index) => {
    const stair = index === 0 ? undefined : steps[walked[0]!.from - 1];
    const by: Pick<Visit, 'entry' | 'command'> =
      stair === undefined
        ? into
        : {
            entry: stair.direction === 'u' ? 'up' : stair.direction === 'd' ? 'down' : 'command',
            command: typedOf(stair)
          };
    return cutTall(walking(floor, walked), scale, height).map((part, at) => ({
      floor,
      runs: part.runs,
      ...(at === 0 ? by : { entry: 'carry' as const, command: null })
    }));
  });
}

/** The floors these visits are to, each once with all its runs, by levels from the first's. */
function floorsOf(visits: readonly Visit[]): BoxFloor[] {
  const runs = new Map<BoxFloor, BoxRun[]>();
  for (const visit of visits) {
    runs.set(visit.floor, [...(runs.get(visit.floor) ?? []), ...visit.runs]);
  }
  const ground = visits[0]?.floor.level ?? 0;
  return [...runs].map(([floor, walked]) => ({
    ...walking(floor, walked),
    level: floor.level - ground
  }));
}

/**
 * Main's boxes as they are drawn. One too tall at `scale` is as few boxes as
 * hold it: floors that follow each other are stacked in one until the next
 * would not fit (Ray, 2026-12-25).
 */
export function cutBoxes(
  boxes: readonly RouteBox[],
  steps: readonly RouteStep[],
  scale: number,
  height: number
): DrawnBox[] {
  const drawn: DrawnBox[] = [];
  for (const [index, box] of boxes.entries()) {
    const { entry, floors } = box;
    const into = {
      entry: index === 0 ? 'start' : entry === null ? 'carry' : 'command',
      command: entry?.command ?? null
    } as const;
    if (heightAt(floors, scale) <= height) {
      drawn.push(boxOf(into.entry, into.command, floors));
      continue;
    }
    const stacks: Visit[][] = [];
    for (const visit of visitsOf(box, into, steps, scale, height)) {
      const stack = stacks.at(-1);
      const joins =
        stack !== undefined &&
        visit.entry !== 'carry' &&
        heightAt(floorsOf([...stack, visit]), scale) <= height;
      if (joins) stack.push(visit);
      else stacks.push([visit]);
    }
    for (const stack of stacks) {
      drawn.push(boxOf(stack[0]!.entry, stack[0]!.command, floorsOf(stack)));
    }
  }
  return drawn;
}

/** `walked` and up to so many cells past it, no further than the map has rooms. */
function shownRound(floor: BoxFloor, across: number, down: number): MapWindow {
  const all = spanOf(floor.map, new Set(floor.map.cells.map((cell) => cell.id))) ?? floor.walked;
  const { walked } = floor;
  return {
    minX: Math.max(all.minX, walked.minX - across),
    maxX: Math.min(all.maxX, walked.maxX + across),
    minY: Math.max(all.minY, walked.minY - down),
    maxY: Math.min(all.maxY, walked.maxY + down)
  };
}

/** Lays the boxes out at one size of room, each as high as `height` lets it show map. */
export function layBoxes(
  boxes: readonly DrawnBox[],
  scale: number,
  margin: number,
  height: number
): Strip {
  const placed: PlacedBox[] = [];
  let x = 0;
  for (const box of boxes) {
    if (placed.length > 0) x += box.entry === 'carry' ? BOX.carry : BOX.gutter;
    const levels = levelsOf(box.floors);
    const stacked = levels.length > 1;
    const spare = height - around(levels.length) - roomsHigh(box.floors) * scale;
    const down = Math.max(
      stacked ? 0 : LEAST_MARGIN,
      Math.floor(spare / scale / 2 / levels.length)
    );
    const across = stacked ? Math.min(margin, STACK_MARGIN) : margin;
    const names = stacked ? floorNames(box.floors) : null;
    const bar = stacked ? BOX.title : 0;
    const floors: PlacedFloor[] = [];
    let y = BOX.head + BOX.pad;
    let wide = 0;
    for (const level of levels) {
      let left = BOX.pad;
      let tall = 0;
      for (const [at, floor] of box.floors.entries()) {
        if (floor.level !== level) continue;
        const window = shownRound(floor, across, down);
        const width = columns(window) * scale;
        const high = rowsOf(window) * scale;
        const title = names?.[at] ?? null;
        const panel = Math.max(
          width,
          title === null ? 0 : title.length * BOX.titleChar + BOX.titleRest
        );
        floors.push({
          floor,
          window,
          title,
          x: left + (panel - width) / 2,
          y: y + bar,
          width,
          height: high,
          panel: { x: left, y, width: panel, height: high + bar }
        });
        left += panel + BOX.beside;
        tall = Math.max(tall, high);
      }
      wide = Math.max(wide, left - BOX.beside);
      y += bar + tall + BOX.stairs;
    }
    const width = Math.max(box.name.length * BOX.headChar + BOX.headRest, wide + BOX.pad);
    const high = y - BOX.stairs + BOX.pad;
    const top = Math.max(0, (height - high) / 2);
    const inset = x + (width - wide - BOX.pad) / 2;
    placed.push({
      box,
      x,
      y: top,
      width,
      height: high,
      floors: floors.map((floor) => ({
        ...floor,
        x: floor.x + inset,
        y: floor.y + top,
        panel: { ...floor.panel, x: floor.panel.x + inset, y: floor.panel.y + top }
      }))
    });
    x += width;
  }
  return {
    scale,
    width: x,
    height: Math.max(height, ...placed.map((box) => box.height)),
    boxes: placed
  };
}

interface Sizes {
  /** The fewest pixels a room is drawn at before a box is cut. */
  least: number;
  /** What a room keeps where the boxes run on past the window. */
  usual: number;
  most: number;
  /** The most rooms of map shown round the way. */
  margin: number;
}

/**
 * The largest rooms that keep every box whole in height and, where they can,
 * all the boxes in the window; then as much map round the way as still fits.
 */
export function fitBoxes(
  boxes: readonly RouteBox[],
  steps: readonly RouteStep[],
  window: Box,
  { least, usual, most, margin }: Sizes
): BoxPlan {
  const cut = cutBoxes(boxes, steps, least, window.height);
  const tall = Math.max(
    least,
    Math.min(
      most,
      ...cut.map(({ floors }) => {
        const none = heightAt(floors, 0);
        return (window.height - none) / (heightAt(floors, 1) - none);
      })
    )
  );
  const widthAt = (scale: number, round: number): number =>
    layBoxes(cut, scale, round, window.height).width;
  const fits = (scale: number, round = LEAST_MARGIN): boolean =>
    widthAt(scale, round) <= window.width;
  let scale = tall;
  if (!fits(tall)) {
    // Half a pixel is finer than the eye reads, and at most a hundred layouts.
    let down = tall;
    while (down > least && !fits(down)) down = Math.max(least, down - 0.5);
    scale = fits(down) ? down : Math.min(tall, usual);
  }
  let round: number = STACK_MARGIN;
  while (round < margin && fits(scale, round + 1)) round += 1;
  return { boxes: cut, scale, margin: round };
}

/** The cell of a room on a floor, by its id. */
const cellOn = (floor: BoxFloor, room: RoomId): MapCell | undefined =>
  floor.map.cells.find((cell) => cell.id === room);

/** Where a step's room is drawn. */
export interface Spot {
  x: number;
  y: number;
  floor: PlacedFloor;
}

/** Every spot of a strip, by step: the first a step is drawn at, and the last (a cut line's room is drawn twice). */
export function spotsOf(strip: Strip): { first: Map<number, Spot>; last: Map<number, Spot> } {
  const first = new Map<number, Spot>();
  const last = new Map<number, Spot>();
  for (const box of strip.boxes) {
    for (const floor of box.floors) {
      for (const { room, step } of reached(floor.floor)) {
        const cell = cellOn(floor.floor, room);
        if (cell === undefined) continue;
        const spot: Spot = {
          x: floor.x + (cell.gx - floor.window.minX + 0.5) * strip.scale,
          y: floor.y + (cell.gy - floor.window.minY + 0.5) * strip.scale,
          floor
        };
        const known = first.get(step);
        if (known === undefined || known.x > spot.x) first.set(step, spot);
        const late = last.get(step);
        if (late === undefined || late.x <= spot.x) last.set(step, spot);
      }
    }
  }
  return { first, last };
}

/** The line from one box to the next, and what is typed to follow it. */
export interface BoxLink {
  entry: BoxEntry;
  command: string | null;
  points: Array<{ x: number; y: number }>;
  /** Where the line comes into the box: its arrow. */
  tip: { x: number; y: number };
  label: { x: number; y: number };
}

/** A way up or down between two floors of a box, with each direction it is walked. */
export interface Stairs {
  ways: Array<'u' | 'd'>;
  /** What is typed to take them, where it is not the bare direction. */
  command: string | null;
  /** The line between the floors, and its part over each floor down to the room. */
  between: Array<{ x: number; y: number }>;
  over: Array<{ x: number; y1: number; y2: number }>;
  label: { x: number; y: number };
}

/** A typed exit between two rooms of one floor, which no corridor of the map draws. */
export interface Hop {
  command: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

export interface StripLines {
  links: BoxLink[];
  stairs: Stairs[];
  hops: Hop[];
}

interface Flight {
  ways: Set<'u' | 'd'>;
  command: string | null;
  top: Spot;
  bottom: Spot;
}

/** The command of a step, where it says more than its direction. */
const typedOf = (step: RouteStep): string | null =>
  step.command === step.direction ? null : step.command;

/** The lines drawn over a strip: from box to box, up and down between floors, and typed exits. */
export function linesOf(strip: Strip, steps: readonly RouteStep[]): StripLines {
  const { first, last } = spotsOf(strip);
  const links: BoxLink[] = [];
  const stairs: Stairs[] = [];
  const hops: Hop[] = [];
  for (const [index, to] of strip.boxes.entries()) {
    const from = strip.boxes[index - 1];
    if (from !== undefined) {
      const out = last.get(from.box.to);
      const into = to.box.entry === 'carry' ? last.get(to.box.from) : first.get(to.box.from);
      const leaves = to.box.entry === 'carry' ? first.get(from.box.to) : out;
      if (leaves !== undefined && into !== undefined) {
        const right = from.x + from.width;
        const middle = (right + to.x) / 2;
        links.push({
          entry: to.box.entry,
          command: to.box.command,
          points: [
            leaves,
            { x: middle, y: leaves.y },
            { x: middle, y: into.y },
            { x: into.x - strip.scale * 0.55, y: into.y }
          ].map(({ x, y }) => ({ x, y })),
          tip: { x: to.x, y: into.y },
          label: { x: middle, y: (leaves.y + into.y) / 2 }
        });
      }
    }
    const flights = new Map<string, Flight>();
    for (let step = to.box.from + 1; step <= to.box.to; step += 1) {
      const taken = steps[step - 1];
      const a = last.get(step - 1);
      const b = first.get(step);
      if (taken === undefined || a === undefined || b === undefined || !isJump(taken)) continue;
      if (a.floor === b.floor) {
        hops.push({ command: taken.command, from: { x: a.x, y: a.y }, to: { x: b.x, y: b.y } });
        continue;
      }
      if (taken.direction !== 'u' && taken.direction !== 'd') continue;
      const key = [taken.from, taken.to].sort().join(' ');
      const known = flights.get(key);
      if (known !== undefined) known.ways.add(taken.direction);
      else {
        const [top, bottom] = a.y < b.y ? [a, b] : [b, a];
        flights.set(key, {
          ways: new Set([taken.direction]),
          command: typedOf(taken),
          top,
          bottom
        });
      }
    }
    stairs.push(...stairsOf([...flights.values()], strip.scale));
  }
  return { links, stairs, hops };
}

/** The farthest apart two lines through one gap are (an arrow's height and a little), and the part of the gap they share out. */
const LANE = 17;
const LANES = 34;

/**
 * Stairs that pass each other in one gap each take a lane of it, the longest
 * highest, so no two run along one line.
 */
function stairsOf(flights: Flight[], scale: number): Stairs[] {
  const across = (flight: Flight): number => Math.abs(flight.top.x - flight.bottom.x);
  const sorted = flights.sort((a, b) => across(b) - across(a));
  // Beside the rooms' middles, where the way's own line runs.
  const aside = scale * 0.3;
  return sorted.map((flight) => {
    const { ways, command, top, bottom } = flight;
    const [left, right] = [Math.min(top.x, bottom.x) - LANE, Math.max(top.x, bottom.x) + LANE];
    const gap = sorted.filter(
      (other) =>
        other.bottom.floor.panel.y === bottom.floor.panel.y &&
        Math.min(other.top.x, other.bottom.x) < right &&
        Math.max(other.top.x, other.bottom.x) > left
    );
    const lane = (gap.indexOf(flight) - (gap.length - 1) / 2) * Math.min(LANE, LANES / gap.length);
    const y = bottom.floor.panel.y - BOX.stairs / 2 + lane;
    const [x1, x2] = [top.x + aside, bottom.x + aside];
    const floorEnds = top.floor.panel.y + top.floor.panel.height;
    return {
      ways: [...ways],
      command,
      between: [
        { x: x1, y: floorEnds },
        { x: x1, y },
        { x: x2, y },
        { x: x2, y: bottom.floor.panel.y }
      ],
      over: [
        { x: x1, y1: top.y, y2: floorEnds },
        { x: x2, y1: bottom.floor.y, y2: bottom.y }
      ],
      label: { x: (x1 + x2) / 2, y }
    };
  });
}

/**
 * Where each page starts, in pixels along the strip: the first at the strip's
 * left, each next with the box the last page cut off at the window's left
 * edge, whole. A box wider than the window is gone along most of a window at a
 * time. A strip the window holds is one page, centred.
 */
export function pagesAlong(strip: Strip, width: number): number[] {
  if (strip.width <= width) return [(strip.width - width) / 2];
  const pages: number[] = [-BOX.edge];
  for (;;) {
    const at = pages.at(-1)!;
    const cut = strip.boxes.find((box) => box.x + box.width > at + width);
    if (cut === undefined) return pages;
    const next = cut.x - BOX.edge;
    pages.push(next > at + 1 ? next : at + width * 0.85);
  }
}

/** How far into the way the strip is at `x`: between a box's first and last step, by how far across it. */
export function stepAt(strip: Strip, x: number): number {
  const box = strip.boxes.find((each) => each.x + each.width > x) ?? strip.boxes.at(-1);
  if (box === undefined) return 0;
  const across = Math.max(0, Math.min(1, (x - box.x) / box.width));
  return box.box.from + across * (box.box.to - box.box.from);
}

/** The page that far into the way (`stepAt`), on a strip of any size. */
export function pageOfStep(strip: Strip, pages: readonly number[], step: number): number {
  // A line carrying on shares its step between two boxes: it is on the one it goes on in.
  const box = strip.boxes.findLast((each) => each.box.from <= step);
  if (box === undefined || step === 0) return 0;
  const { from, to } = box.box;
  const across = to === from ? 0 : Math.max(0, (step - from) / (to - from));
  return Math.max(
    0,
    pages.findLastIndex((at) => at <= box.x + across * box.width)
  );
}

/** A point along one strip, at the same place in the same box of another. */
export function carriedAlong(from: Strip, to: Strip, x: number): number {
  let [left, onto] = [0, 0];
  for (const [index, box] of from.boxes.entries()) {
    const other = to.boxes[index]!;
    if (x < box.x) {
      const gap = box.x - left;
      return onto + ((x - left) / Math.max(1, gap)) * (other.x - onto);
    }
    if (x < box.x + box.width) return other.x + ((x - box.x) / box.width) * other.width;
    [left, onto] = [box.x + box.width, other.x + other.width];
  }
  return onto + x - left;
}
