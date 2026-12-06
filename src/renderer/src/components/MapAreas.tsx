/**
 * The exit compass zoomed out (user, 2026-12-06): each area glows in its hue
 * under the rooms and its name is written over it (`mapAreas`, computed once
 * in `MapPlan` for both). The name is MegaMUD's goto folder where the area's
 * rooms have one, else the word most of their names start with. See
 * `mudengine-ui` › `parts/map.md`, *The exit compass*.
 */
import { memo, useId } from 'react';

import { MAP_CELL, type MapNode } from '@shared/map';
import type { MapArea } from '@shared/areas';
import { tuning } from '../lib/tuning';

export interface Areas {
  areas: readonly MapArea[];
  of: ReadonlyMap<string, number>;
}

/** Under the rooms: a soft disc per room in its area's hue. */
export const AreaGlow = memo(function AreaGlow({
  areas,
  nodes
}: {
  areas: Areas;
  nodes: readonly MapNode[];
}) {
  const glow = useId();
  return (
    <>
      <defs>
        <filter height="200%" id={glow} width="200%" x="-50%" y="-50%">
          <feGaussianBlur stdDeviation={MAP_CELL * 0.45} />
        </filter>
      </defs>
      <g className="map-glow" filter={`url(#${glow})`}>
        {nodes.map((node) => (
          <circle
            cx={node.x}
            cy={node.y}
            data-hue={areas.areas[areas.of.get(node.id) ?? -1]?.hue}
            key={node.id}
            r={MAP_CELL * 0.8}
          />
        ))}
      </g>
    </>
  );
});

/** Over the rooms: each area's name, at a fixed size on screen so it reads at any zoom. */
export const AreaNames = memo(function AreaNames({
  areas,
  perRoom
}: {
  areas: Areas;
  perRoom: number;
}) {
  // Map units per pixel: a room is `MAP_CELL` units and `perRoom` pixels.
  const unit = MAP_CELL / perRoom;
  const { mapAreaLabelPx, mapAreaRooms } = tuning();
  return (
    <g className="map-area-names" style={{ fontSize: mapAreaLabelPx * unit }}>
      {areas.areas
        .filter((area) => area.rooms.length >= mapAreaRooms)
        .map((area) => (
          <text
            data-hue={area.hue}
            key={`${area.name}:${area.x},${area.y}`}
            strokeWidth={mapAreaLabelPx * 0.3 * unit}
            textAnchor="middle"
            x={area.x}
            y={area.y}
          >
            {area.name}
          </text>
        ))}
    </g>
  );
});
