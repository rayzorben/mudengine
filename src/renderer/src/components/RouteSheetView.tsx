/**
 * A page of the route preview that holds several short stretches, drawn whole
 * (`SheetPicture`) and fitted to its box; the pager moves between pages. Where
 * the floors go is `layoutSheet`'s. See `mudengine-ui` › `parts/map.md` ›
 * *The route preview*.
 */
import { memo, useMemo } from 'react';

import { MapLegend } from './MapPlan';
import SheetPicture from './SheetPicture';
import { useMapStyle } from '../hooks/useMapStyle';
import { keepFocus } from '../lib/focus';
import type { RoomMarks } from '../lib/mapView';
import { layoutSheet } from '../lib/routeSheet';
import { tuning } from '../lib/tuning';
import { DEFAULT_MAP_LEGEND, type MapLegendLayout } from '@shared/map';
import type { RouteSheet } from '@shared/routeLegs';
import type { RoomId } from '@shared/world';

export interface RouteSheetViewProps {
  sheet: RouteSheet;
  /** The character's room, ringed where a floor shows it. */
  you: RoomId | null;
  /** Rooms to ring as where the page ends. */
  stops: readonly RoomId[];
  /** What every map draws on its rooms (`useRoomMarks`). */
  rooms: RoomMarks;
  onPeek?: (room: RoomId, at: SVGGElement, settled: boolean) => void;
  onPeekEnd?: () => void;
  /** Where the key is drawn: the Map card's setting. */
  legend?: MapLegendLayout;
}

function RouteSheetView({
  sheet,
  you,
  stops,
  rooms,
  onPeek,
  onPeekEnd,
  legend = DEFAULT_MAP_LEGEND
}: RouteSheetViewProps) {
  const layout = useMemo(() => layoutSheet(sheet, stops, tuning().mapTrailBands), [sheet, stops]);
  const { x, y, width, height } = layout.box;
  const room = tuning().mapRoomRadius;
  const style = useMapStyle();
  return (
    <div className="map-box" data-legend={legend}>
      <div className="map-view map-sheet" onMouseDown={keepFocus}>
        <SheetPicture
          layout={layout}
          onPeek={onPeek}
          onPeekEnd={onPeekEnd}
          rooms={rooms}
          style={style}
          viewBox={{
            x: x - room,
            y: y - room,
            width: width + room * 2,
            height: height + room * 2
          }}
          you={you}
        />
      </div>
      <MapLegend layout={legend} style={style} />
    </div>
  );
}

export default memo(RouteSheetView);
