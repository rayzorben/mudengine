/**
 * What a map picture is handed, whichever way it draws (`mudengine-ui` ›
 * `parts/map.md`): the classic shapes (`Picture` in `MapPlan`) and the exit
 * compass (`CompassPicture`) take the same props, so every surface draws
 * either one and `ui.mapStyle` picks which.
 *
 * Also the one answer to what pressing a way off the plane does, which both
 * pictures draw as a control.
 */
import type {
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
  MutableRefObject,
  PointerEvent as ReactPointerEvent
} from 'react';

import type { StopFlag } from './builder';
import { keepFocus } from './focus';
import { t } from './i18n';
import { tuning } from './tuning';
import type { MapAway, MapDrawing, MapTrail } from '@shared/map';
import type { RoomId } from '@shared/world';
import type { MapDetail } from './mapView';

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
export const MARKS = {
  /** The route's halo. Filled, no stroke, so it reaches exactly its radius. */
  onroute: { over: 1.6, stroke: 0 },
  /** A stop this lap still owes, dashed. */
  stop: { over: 2.2, stroke: 0.8 },
  /** Which room is mine — the one deliberately loud element on the surface. */
  you: { over: 2.2, stroke: 0.8 },
  /** The builder's stop selected in its list. */
  selected: { over: 1.6, stroke: 0.6 },
  /** The corpse's ring (`CorpseMark`), outside the `you` ring so standing on the corpse shows both. */
  corpse: { over: 3, stroke: 0.7 }
} as const;

/** A press on a teleport: the builder's pick, or a route to where it lands. */
export interface TeleportPress {
  means: 'pick' | 'route';
  take(away: MapAway, from: RoomId): void;
}

/**
 * The loop builder's own marks: a numbered pin on each stop, a ring on the
 * one selected in its list, and the way as thin strokes per leg
 * (`builderWay`), the hovered leg lit. Drawn by `BuilderWayLines` and
 * `BuilderPins` on both pictures.
 */
export interface BuilderMarks {
  /** The stops in order; a pin says its place from 1, the start's in the start colour. */
  stops: readonly RoomId[];
  /** The stop selected in the list, or null. */
  selected: RoomId | null;
  /** Each leg's rooms, its first included (`legRooms`). */
  legs: readonly (readonly RoomId[])[];
  /** The leg whose row is hovered, or null. */
  lit: number | null;
  /** The leg that walks home to stop 1 (`homeLeg`), drawn as its own dashed lane; null when none. */
  home: number | null;
  /** The options turned on at each stop, a dot each beside its pin. */
  flagged: ReadonlyMap<RoomId, readonly StopFlag[]>;
}

export interface PictureProps {
  /** Drawn at every zoom, over everything, at least `corpseScale` times their size. */
  corpses: readonly RoomId[];
  corpseScale?: number;
  /** `plain` leaves out every mark but the `you` ring, the route and the builder's marks. */
  detail?: MapDetail;
  /**
   * While `plain`, how far in the exit compass's room tiles have come
   * (`revealAt`): 0 draws none but the rooms a mark is on, 1 (the default)
   * every room. The classic shapes draw every room at any zoom.
   */
  reveal?: number;
  /** While `plain`, the hue of each room's area (`MapArea.hue`), which its tile's edge wears. */
  hues?: ReadonlyMap<RoomId, number>;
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
  /** The character the map follows, or null on a map that follows nobody. */
  walker: Walker | null;
}

/**
 * The character a map follows (user, 2026-12-06): its name for the flag over
 * its room, the rooms it last walked through, oldest first, for its footsteps
 * and the way it is facing, and what brings the map back to it from the edge.
 */
export interface Walker {
  name: string | null;
  steps: readonly RoomId[];
  home: (() => void) | null;
}

/**
 * What a way out says before it is pressed, and what the press does. The
 * label carries the price the realm stated beside the way: a door on the way
 * up is said here, where the corridor's mark would say it on the plane.
 */
export interface AwayPress {
  label: string;
  take(): void;
}

/**
 * Up and down look; a teleport is the surface's `TeleportPress`, and with
 * none it is not drawn (null).
 */
export function pressOf(
  away: MapAway,
  from: RoomId,
  onLook: (away: MapAway) => void,
  onTeleport: TeleportPress | undefined
): AwayPress | null {
  const said = (where: string): string =>
    away.obstacle === undefined
      ? where
      : t('cards.map.away.gatedTitle', { where, detail: away.obstacle.detail });
  switch (away.kind) {
    case 'up':
      return {
        label: said(t('cards.map.away.up', { roomName: away.name })),
        take: () => onLook(away)
      };
    case 'down':
      return {
        label: said(t('cards.map.away.down', { roomName: away.name })),
        take: () => onLook(away)
      };
    case 'teleport':
      return onTeleport === undefined
        ? null
        : {
            label: said(teleportTitle(away, onTeleport)),
            take: () => onTeleport.take(away, from)
          };
    default: {
      const never: never = away.kind;
      return never;
    }
  }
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

/**
 * A small arrowhead at the middle of a leg, pointing the way it is walked, in
 * the map's own units so it zooms with the rooms. Sized off the room's radius;
 * the legend's keys hand in their own size. The midpoint, because every leg's
 * end is another leg's start and an arrow there fights the room marker.
 */
export function arrowAt(
  leg: { x1: number; y1: number; x2: number; y2: number },
  scale?: number
): string {
  const size = scale ?? tuning().mapRoomRadius / 1.5;
  const dx = leg.x2 - leg.x1;
  const dy = leg.y2 - leg.y1;
  const length = Math.hypot(dx, dy);
  // A corridor of no length has no direction; zero would put NaN in the DOM.
  if (length === 0) return '';
  const ux = dx / length;
  const uy = dy / length;
  const mx = (leg.x1 + leg.x2) / 2;
  const my = (leg.y1 + leg.y2) / 2;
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
export function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * The hazard triangle a trapped corridor wears, centred on a point: 3.2 wide
 * and 2.8 tall in a four-unit passage, so it reads as a mark on the passage.
 */
export function trapPoints(x: number, y: number, scale = 1): string {
  const w = 1.6 * scale;
  const up = 1.6 * scale;
  const down = 1.2 * scale;
  return `${x},${y - up} ${x + w},${y + down} ${x - w},${y + down}`;
}

/** What a room answers to: a click (the builder's pick, else settling the quick view) and a rest. */
export interface RoomHandlers {
  /** The room's name as the control's accessible name, where it is a control. */
  label: string | undefined;
  props: {
    onClick?: (event: ReactMouseEvent<SVGGElement>) => void;
    onMouseDown?: typeof keepFocus;
    onKeyDown?: (event: KeyboardEvent<SVGGElement>) => void;
    role?: 'button';
    tabIndex?: number;
    onPointerEnter?: (event: ReactPointerEvent<SVGGElement>) => void;
    onPointerLeave?: () => void;
  };
}

/**
 * A room's click and rest, the same on every picture. A surface that gave the
 * click a meaning keeps it (the builder's pick); everywhere else the click
 * settles the quick view. A room with neither is a picture, not a control.
 * The rest opens the quick view after `roomPeekDelayMs` on the one `dwell`
 * timer the picture owns, so a second room entered cancels the first.
 */
export function roomHandlers(
  node: { id: RoomId; name: string },
  on: Pick<PictureProps, 'onChoose' | 'onPeek' | 'onPeekEnd'>,
  dwell: MutableRefObject<number | undefined>
): RoomHandlers {
  const { onChoose: pick, onPeek, onPeekEnd } = on;
  const choose =
    pick !== undefined
      ? (): void => {
          const [mapId, roomId] = node.id.split('/');
          pick(Number(mapId), Number(roomId));
        }
      : onPeek !== undefined
        ? (at: SVGGElement): void => onPeek(node.id, at, true)
        : undefined;
  const control =
    choose === undefined
      ? {}
      : {
          onClick: (event: ReactMouseEvent<SVGGElement>): void => choose(event.currentTarget),
          onMouseDown: keepFocus,
          onKeyDown: (event: KeyboardEvent<SVGGElement>): void => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            choose(event.currentTarget);
          },
          role: 'button' as const,
          tabIndex: 0
        };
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
  return { label: choose === undefined ? undefined : node.name, props: { ...control, ...peek } };
}
