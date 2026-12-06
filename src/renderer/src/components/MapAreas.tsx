/**
 * The exit compass zoomed out (user, 2026-12-06): each area's paths are a
 * ribbon in its hue with a glow under it, and its name is written over it
 * (`mapAreas`, computed once in `MapPlan` for both). The name is MegaMUD's
 * goto folder where the area's rooms have one, else the word most of their
 * names start with, and no name covers another (`placeAreaNames`). See
 * `mudengine-ui` › `parts/map.md`, *The exit compass*.
 */
import { memo, useId, useMemo } from 'react';

import { MAP_CELL, type MapDrawing } from '@shared/map';
import type { MapArea } from '@shared/areas';
import { placeAreaNames } from '../lib/areaNames';
import { ribbonAt } from '../lib/mapReveal';
import { tuning } from '../lib/tuning';

export interface Areas {
  areas: readonly MapArea[];
  of: ReadonlyMap<string, number>;
}

/** How much wider than the ribbon its glow is drawn before it is blurred, in map units. */
const GLOW_OVER = MAP_CELL * 0.6;

/**
 * One path per area: every corridor out of its rooms, and a point for a room
 * no drawn corridor reaches, which a round cap draws as a dot.
 */
function ribbonPaths(areas: Areas, drawing: MapDrawing): string[] {
  const parts: string[][] = areas.areas.map(() => []);
  const joined = new Set<string>();
  for (const link of drawing.links) {
    joined.add(link.from);
    joined.add(link.to);
    parts[areas.of.get(link.from) ?? -1]?.push(`M${link.x1} ${link.y1}L${link.x2} ${link.y2}`);
  }
  for (const node of drawing.nodes) {
    if (!joined.has(node.id)) parts[areas.of.get(node.id) ?? -1]?.push(`M${node.x} ${node.y}h0`);
  }
  return parts.map((part) => part.join(''));
}

/**
 * Under the rooms: each area's paths as a ribbon in its hue, a blurred copy
 * under it for the glow. Wide and bright with no tiles on it, thinner and
 * dimmer as they come in (`ribbonAt`).
 */
export const AreaRibbons = memo(function AreaRibbons({
  areas,
  drawing,
  reveal
}: {
  areas: Areas;
  drawing: MapDrawing;
  reveal: number;
}) {
  const glow = useId();
  const paths = useMemo(() => ribbonPaths(areas, drawing), [areas, drawing]);
  const { width, opacity } = ribbonAt(reveal);
  const drawn = (className: string) =>
    paths.map((d, at) =>
      d === '' ? null : (
        <path className={className} d={d} data-hue={areas.areas[at]!.hue} key={at} />
      )
    );
  return (
    <>
      <defs>
        <filter height="200%" id={glow} width="200%" x="-50%" y="-50%">
          <feGaussianBlur stdDeviation={MAP_CELL * 0.45} />
        </filter>
      </defs>
      <g className="map-glow" filter={`url(#${glow})`} strokeWidth={width + GLOW_OVER}>
        {drawn('map-glow-path')}
      </g>
      <g className="map-ribbons" opacity={opacity} strokeWidth={width}>
        {drawn('map-ribbon')}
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
  const {
    mapAreaRooms: smallest,
    mapAreaLabelPx: smallPx,
    mapAreaMediumRooms: mediumRooms,
    mapAreaMediumLabelPx: mediumPx,
    mapAreaLargeRooms: largeRooms,
    mapAreaLargeLabelPx: largePx,
    mapAreaNameApartPx: apartPx,
    mapAreaNameCover: cover,
    mapAreaNameMoves: moves
  } = tuning();
  const placed = useMemo(
    () =>
      placeAreaNames(areas.areas, perRoom, {
        smallest,
        px: smallPx,
        mediumRooms,
        mediumPx,
        largeRooms,
        largePx,
        apartPx,
        cover,
        moves
      }),
    [
      areas,
      perRoom,
      smallest,
      smallPx,
      mediumRooms,
      mediumPx,
      largeRooms,
      largePx,
      apartPx,
      cover,
      moves
    ]
  );
  return (
    <g className="map-area-names">
      {placed.map(({ area, x, y, px, width }) => (
        <text
          data-hue={area.hue}
          dominantBaseline="central"
          fontSize={px * unit}
          key={`${area.name}:${area.x},${area.y}`}
          lengthAdjust="spacing"
          strokeWidth={px * 0.3 * unit}
          textAnchor="middle"
          textLength={width * unit}
          x={x}
          y={y}
        >
          {area.name}
        </text>
      ))}
    </g>
  );
});
