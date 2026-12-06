/**
 * The character on the exit compass (user, 2026-12-06): its name on a flag
 * over the room it stands in, and, once its room is off the window, a mark on
 * the window's edge that brings the map back to it (`Walker`). See
 * `mudengine-ui` › `parts/map.md`, *The exit compass*.
 */
import type { KeyboardEvent } from 'react';

import { headingPoints, TILE } from '../lib/compass';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { tuning } from '../lib/tuning';
import { MAP_CELL } from '@shared/map';

/**
 * The name over the room, a halo of the flag's colour round each letter, so
 * the flag is as wide as the name the font draws and no wider.
 */
export function NameFlag({ name, node }: { name: string; node: { x: number; y: number } }) {
  const top = node.y - TILE.here / 2 - 3.4;
  return (
    <g className="map-flag">
      <line x1={node.x} x2={node.x} y1={node.y - TILE.here / 2} y2={top + 1.2} />
      <text textAnchor="middle" x={node.x} y={top + 0.62}>
        {name}
      </text>
    </g>
  );
}

/**
 * The character off the window: an arrow on the edge pointing at its room,
 * or, where its room is placed but not among the cells this map holds, a chip
 * with no direction. Nothing while its room is unknown or the map is empty.
 */
export function EdgeArrow({
  home,
  perRoom,
  placed,
  shown,
  target
}: {
  home: (() => void) | null;
  perRoom: number;
  /** Whether the character's room is known and the map has rooms to point from. */
  placed: boolean;
  shown: { x: number; y: number; width: number; height: number };
  target: { x: number; y: number } | undefined;
}) {
  if (home === null || !placed) return null;
  const inside =
    target !== undefined &&
    target.x >= shown.x &&
    target.x <= shown.x + shown.width &&
    target.y >= shown.y &&
    target.y <= shown.y + shown.height;
  if (inside) return null;
  // Map units per pixel: a room is `MAP_CELL` units and `perRoom` pixels.
  const unit = MAP_CELL / perRoom;
  const r = tuning().mapEdgeMarkPx * unit;
  const cx = shown.x + shown.width / 2;
  const cy = shown.y + shown.height / 2;
  const press = {
    className: 'map-edge',
    onClick: home,
    onMouseDown: keepFocus,
    onKeyDown: (event: KeyboardEvent<SVGGElement>) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      home();
    },
    role: 'button' as const,
    tabIndex: 0
  };
  if (target === undefined) {
    const y = shown.y + shown.height - r * 1.6;
    return (
      <g {...press} data-direction="none">
        <title>{t('cards.map.edge.unplaced')}</title>
        <rect height={r * 1.6} rx={r * 0.8} width={r * 4} x={cx - r * 2} y={y - r * 0.8} />
        <text style={{ fontSize: r * 0.85 }} textAnchor="middle" x={cx} y={y + r * 0.3}>
          {t('cards.map.edge.you')}
        </text>
      </g>
    );
  }
  // Where the line from the middle of the window to the room leaves it, inset by the mark.
  const dx = target.x - cx;
  const dy = target.y - cy;
  const reach = Math.max(
    0,
    Math.min(
      (shown.width / 2 - r * 1.6) / Math.max(Math.abs(dx), 1e-6),
      (shown.height / 2 - r * 1.6) / Math.max(Math.abs(dy), 1e-6)
    )
  );
  const x = cx + dx * reach;
  const y = cy + dy * reach;
  return (
    <g {...press} data-direction="known">
      <title>{t('cards.map.edge.toward')}</title>
      <circle cx={x} cy={y} r={r} />
      <polygon
        className="map-edge-arrow"
        points={headingPoints({ x, y }, Math.atan2(dy, dx), r * 0.62)}
      />
    </g>
  );
}
