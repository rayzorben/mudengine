/**
 * One box of the route panel's map: its number, name and steps, and each of
 * its floors drawn with the live map's own picture (`pictureFor`), a named
 * bar over each where there is more than one. Where everything goes is
 * `lib/routeBoxes.ts`'s. See `mudengine-ui` › `parts/map.md` › *The route
 * panel's map*.
 */
import { memo, useMemo } from 'react';

import { pictureFor } from './MapPlan';
import { t } from '../lib/i18n';
import type { RoomMarks } from '../lib/mapView';
import { BOX, type PlacedBox, type PlacedFloor } from '../lib/routeBoxes';
import { tuning } from '../lib/tuning';
import type { MapStyle } from '@shared/config';
import { inWindow, layoutMap, MAP_CELL, trailOf, type MapAway, type MapTrail } from '@shared/map';
import type { RoomId } from '@shared/world';

interface PictureHands {
  style: MapStyle;
  /** The room the way starts in, ringed on the first box. */
  you: RoomId | null;
  /** What every map draws on its rooms (`useRoomMarks`). */
  rooms: RoomMarks;
  onLook(away: MapAway): void;
  onPeek?: (room: RoomId, at: SVGGElement, settled: boolean) => void;
  onPeekEnd?: () => void;
}

export interface RouteBoxViewProps extends PictureHands {
  placed: PlacedBox;
  /** Its place in the way, from 1. */
  place: number;
}

/* Held apart from the strip, so a drag or a page redraws no room. */
const FloorPicture = memo(function FloorPicture({
  placed,
  style,
  you,
  rooms,
  onLook,
  onPeek,
  onPeekEnd
}: PictureHands & { placed: PlacedFloor }) {
  const { floor, window } = placed;
  const { minX, maxX, minY, maxY } = window;
  const { cells, drawing } = useMemo(() => {
    const shown = floor.map.cells.filter((cell) =>
      inWindow({ minX, maxX, minY, maxY }, cell.gx, cell.gy)
    );
    return { cells: shown, drawing: layoutMap({ ...floor.map, cells: shown }) };
  }, [floor, minX, maxX, minY, maxY]);
  const trail = useMemo((): MapTrail => {
    const trails = floor.runs.map((run) => trailOf(drawing, run.rooms, [], tuning().mapTrailBands));
    return {
      legs: trails.flatMap((each) => each.legs),
      rooms: new Set(trails.flatMap((each) => [...each.rooms])),
      stops: new Set()
    };
  }, [drawing, floor]);
  const found = useMemo(() => new Set(rooms.finds), [rooms.finds]);
  const Drawn = pictureFor(style);
  // The drawing starts at its own outermost room, which may be inside the window's corner.
  const left = Math.min(...cells.map((cell) => cell.gx)) - minX;
  const top = Math.min(...cells.map((cell) => cell.gy)) - minY;
  const x = -(left + 0.5) * MAP_CELL;
  const y = -(top + 0.5) * MAP_CELL;
  return (
    <svg
      aria-hidden="true"
      className="map-plan route-box-picture"
      style={{ width: placed.width, height: placed.height }}
      viewBox={`${x} ${y} ${(maxX - minX + 1) * MAP_CELL} ${(maxY - minY + 1) * MAP_CELL}`}
    >
      <Drawn
        corpses={rooms.corpses}
        drawing={drawing}
        focus="centre"
        found={found}
        marks={undefined}
        onChoose={undefined}
        onLook={onLook}
        onPeek={onPeek}
        onPeekEnd={onPeekEnd}
        onTeleport={undefined}
        trail={trail}
        walker={null}
        you={you}
      />
    </svg>
  );
});

function RouteBoxView({ placed, place, ...hands }: RouteBoxViewProps) {
  const { box } = placed;
  // A room the way is drawn from carries the step before it: a box's own first step is the one in.
  const first = box.entry === 'carry' ? box.from + 1 : Math.max(1, box.from);
  return (
    <section
      aria-label={t('cards.route.map.boxAria', { place, name: box.name, from: first, to: box.to })}
      className="route-box"
      data-entry={box.entry}
      style={{ left: placed.x, top: placed.y, width: placed.width, height: placed.height }}
    >
      <header style={{ height: BOX.head }}>
        <span className="route-box-place">{place}</span>
        <span className="route-box-name" title={box.name}>
          {box.name}
        </span>
        <span className="route-box-steps">
          {first >= box.to
            ? t('cards.route.map.step', { step: Math.max(first, box.to) })
            : t('cards.route.map.stepsFromTo', { from: first, to: box.to })}
        </span>
      </header>
      {placed.floors.map((floor, index) => (
        <div
          className="route-box-floor"
          data-level={floor.floor.level}
          data-stacked={floor.title === null ? undefined : 'true'}
          key={index}
          style={{
            left: floor.panel.x - placed.x,
            top: floor.panel.y - placed.y,
            width: floor.panel.width,
            height: floor.panel.height
          }}
        >
          {floor.title !== null && (
            <div className="route-box-title" style={{ height: BOX.title }}>
              {floor.title}
            </div>
          )}
          <div style={{ marginLeft: floor.x - floor.panel.x }}>
            <FloorPicture
              {...hands}
              placed={floor}
              you={floor.floor.runs.some((run) => run.from === 0) ? hands.you : null}
            />
          </div>
        </div>
      ))}
    </section>
  );
}

export default memo(RouteBoxView);
