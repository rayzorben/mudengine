/**
 * Where the character has been, on the exit compass (Ray, 2026-12-31): the
 * rooms and corridors it walked in one color, brightest the latest, under the
 * route ahead (`walkedLight`). Drawn only along corridors the map draws.
 * `mudengine-ui` › `parts/map.md` › *The trail behind the character*.
 */
import { memo, useMemo, type CSSProperties } from 'react';

import { TILE } from '../lib/compass';
import { t } from '../lib/i18n';
import type { WalkedTrail } from '../lib/mapPicture';
import { ribbonAt } from '../lib/mapReveal';
import { corridorsOf, type MapDrawing } from '@shared/map';

/** The trail's width along a corridor, and how far it reaches past a room's tile, in map units. */
const WAY = 4.4;
const OVER = 2.2;
/** Under this light a piece thins out to nothing, so none ends at a step. */
const FAINT = 0.1;

const lit = (light: number): CSSProperties =>
  ({ '--lit': `${(light * 100).toFixed(1)}%` }) as CSSProperties;

const inColor = (color: string | undefined): CSSProperties | undefined =>
  color === undefined ? undefined : ({ '--map-walked': color } as CSSProperties);

const solid = (light: number): number => Math.min(1, light / FAINT);

/** Dimmest first, so where two pieces meet the later one is on top. */
const byLight = (a: { light: number }, b: { light: number }): number => a.light - b.light;

export const WalkedLayer = memo(function WalkedLayer({
  drawing,
  plain,
  reveal,
  walked
}: {
  drawing: MapDrawing;
  plain: boolean;
  reveal: number;
  walked: WalkedTrail;
}) {
  const { light, color } = walked;
  const corridors = useMemo(() => corridorsOf(drawing), [drawing]);
  const nodes = useMemo(() => new Map(drawing.nodes.map((node) => [node.id, node])), [drawing]);
  const ways = [...light.ways]
    .flatMap(([key, light]) => {
      const link = corridors.get(key);
      return link === undefined || light <= 0 ? [] : [{ key, link, light }];
    })
    .sort(byLight);
  const rooms = [...light.rooms]
    .flatMap(([id, light]) => {
      const node = nodes.get(id);
      return node === undefined ? [] : [{ node, light }];
    })
    .sort(byLight);
  // Zoomed out it covers the area's ribbon, which is as wide as it is legible.
  const width = plain ? ribbonAt(reveal).width : WAY;
  const side = plain ? width : TILE.side + OVER;
  return (
    <g className="map-walked" style={inColor(color)}>
      {ways.map(({ key, link, light }) => (
        <line
          key={key}
          opacity={solid(light)}
          strokeWidth={width}
          style={lit(light)}
          x1={link.x1}
          x2={link.x2}
          y1={link.y1}
          y2={link.y2}
        />
      ))}
      {rooms.map(({ node, light }) => (
        <rect
          height={side}
          key={node.id}
          opacity={solid(light)}
          rx={side * 0.26}
          style={lit(light)}
          width={side}
          x={node.x - side / 2}
          y={node.y - side / 2}
        />
      ))}
    </g>
  );
});

/** The trail's key, from its dim end to its bright one. */
export function WalkedKey({ color }: { color: string | undefined }) {
  return (
    <span data-kind="walked">
      <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
        <g className="map-walked" style={inColor(color)}>
          {[0.15, 0.4, 0.7, 1].map((light, at) => (
            <rect height={4} key={light} style={lit(light)} width={3} x={at * 3 - 6} y={-2} />
          ))}
        </g>
      </svg>
      {t('cards.map.legendWalked')}
    </span>
  );
}
