/**
 * A route sheet as one picture: each floor drawn with the live map's own
 * picture (`pictureFor`), and the join drawn between the end of one stretch
 * and the start of the next. The surface says which part is in view: the Map
 * card's pages the whole sheet, the route panel a page of it. See
 * `mudengine-ui` › `parts/map.md` › *The route preview*.
 */
import { memo, useMemo } from 'react';

import { pictureFor } from './MapPlan';
import { arrowAt } from '../lib/mapPicture';
import { t } from '../lib/i18n';
import type { RoomMarks, ViewBox } from '../lib/mapView';
import { FLOOR_PAD, type SheetJoin, type SheetLayout } from '../lib/routeSheet';
import { tuning } from '../lib/tuning';
import type { MapStyle } from '@shared/config';
import type { MapAway } from '@shared/map';
import type { RoomId } from '@shared/world';

export interface SheetPictureProps {
  layout: SheetLayout;
  /** The part of the sheet in view, in map units. */
  viewBox: ViewBox;
  style: MapStyle;
  /** The character's room, ringed where a floor shows it. */
  you: RoomId | null;
  /** What every map draws on its rooms (`useRoomMarks`). */
  rooms: RoomMarks;
  /** Where the way ends, ringed at `r` units so it is found at any zoom; null draws none. */
  end?: { x: number; y: number; r: number } | null;
  /** A look up or down a room's stairs; absent, no way off a floor is drawn. */
  onLook?: (away: MapAway) => void;
  onPeek?: (room: RoomId, at: SVGGElement, settled: boolean) => void;
  onPeekEnd?: () => void;
}

/**
 * Where a join's badge and label sit, in room radii from the join's middle:
 * the badge beside the line so the arrow on it stays clear, the label past
 * the badge, and the text dropped to sit on the badge's middle.
 */
const JOIN = { badge: 1.6, label: 3, baseline: 0.4 } as const;

/** The glyph on a join's badge. The realm's own words stay in code. */
const GLYPH = { up: '▲', down: '▼', jump: '…', onward: '…' } as const;

function JoinMark({ join }: { join: SheetJoin }) {
  const mx = (join.x1 + join.x2) / 2;
  const my = (join.y1 + join.y2) / 2;
  const command = join.step?.command ?? null;
  /* The bare `u` and `d` say nothing the arrow does not. */
  const said = command !== null && command !== join.step?.direction ? command : null;
  const title =
    command === null
      ? t('cards.map.sheet.onward', { roomName: join.name })
      : t('cards.map.sheet.join', { command, roomName: join.name });
  const badge = tuning().mapRoomRadius;
  return (
    <g className="map-join" data-kind={join.kind}>
      <title>{title}</title>
      <line x1={join.x1} x2={join.x2} y1={join.y1} y2={join.y2} />
      <polygon className="map-join-arrow" points={arrowAt(join)} />
      <circle className="map-join-badge" cx={mx + badge * JOIN.badge} cy={my} r={badge} />
      <text
        className="map-join-glyph"
        textAnchor="middle"
        x={mx + badge * JOIN.badge}
        y={my + badge * JOIN.baseline}
      >
        {GLYPH[join.kind]}
      </text>
      {said !== null && (
        <text className="map-join-label" x={mx + badge * JOIN.label} y={my + badge * JOIN.baseline}>
          {said}
        </text>
      )}
    </g>
  );
}

/* The floors, held apart from the window so a drag or a page redraws no room. */
const Floors = memo(function Floors({
  layout,
  style,
  you,
  rooms,
  onLook,
  onPeek,
  onPeekEnd
}: Omit<SheetPictureProps, 'viewBox' | 'end'>) {
  const found = useMemo(() => new Set(rooms.finds), [rooms.finds]);
  const Drawn = pictureFor(style);
  return (
    <>
      {layout.floors.map((floor, index) => (
        <g className="map-floor" data-level={floor.level} key={index} transform={floor.transform}>
          <rect
            className="map-floor-plane"
            height={floor.drawing.height + FLOOR_PAD * 2}
            rx={FLOOR_PAD / 2}
            width={floor.drawing.width + FLOOR_PAD * 2}
            x={-FLOOR_PAD}
            y={-FLOOR_PAD}
          />
          <Drawn
            corpses={rooms.corpses}
            drawing={floor.drawing}
            focus="centre"
            found={found}
            marks={undefined}
            onChoose={undefined}
            onLook={onLook}
            onPeek={onPeek}
            onPeekEnd={onPeekEnd}
            onTeleport={undefined}
            trail={floor.trail}
            walker={null}
            you={you}
          />
        </g>
      ))}
      <g className="map-joins">
        {layout.joins.map((join, index) => (
          <JoinMark join={join} key={index} />
        ))}
      </g>
    </>
  );
});

function SheetPicture({ viewBox, end = null, ...picture }: SheetPictureProps) {
  const { layout } = picture;
  const { x, y, width, height } = viewBox;
  return (
    <svg
      aria-label={t('cards.map.sheet.ariaLabel', { count: layout.joins.length + 1 })}
      className="map-plan"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      viewBox={`${x} ${y} ${width} ${height}`}
    >
      <Floors {...picture} />
      {end !== null && (
        <circle className="route-map-end" cx={end.x} cy={end.y} r={end.r} strokeWidth={end.r / 4} />
      )}
    </svg>
  );
}

export default memo(SheetPicture);
