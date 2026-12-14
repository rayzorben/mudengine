/**
 * A boss on the exit compass (user, 2026-12-06): a skull and the ring of its
 * respawn clock filling while it is down after this character's last kill, a
 * crown with a heartbeat once that clock has run out (it should be up again),
 * and a dashed crown with no kill on record (`BossState`). The badge owns its
 * clock and ticks only while one is running. See `mudengine-ui` ›
 * `parts/map.md`, *The exit compass*.
 */
import { useEffect, useState } from 'react';

import MapGlyph from './MapGlyph';
import { clockText } from '@shared/clockText';
import { t } from '../lib/i18n';
import { round } from '../lib/mapPicture';
import { bossState, type BossState } from '../lib/respawn';
import { respawnOf } from '@shared/respawn';
import { tuning } from '../lib/tuning';
import type { MapBoss } from '@shared/map';

export default function BossBadge({
  at,
  boss,
  killed,
  size
}: {
  at: { x: number; y: number };
  boss: MapBoss;
  killed: number | null;
  size: number;
}) {
  const [now, setNow] = useState(Date.now);
  const respawn = respawnOf(killed, boss.regenHours, now);
  const state = bossState(respawn, now);
  const counting = state === 'killed';
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), tuning().clockTickMs);
    return () => clearInterval(timer);
  }, [counting]);
  return (
    <BossMark
      at={at}
      r={size / 2}
      share={respawn?.share ?? 0}
      state={state}
      title={titleOf(state, boss.name, respawn === null ? 0 : respawn.due - now)}
    />
  );
}

/** What a boss's mark says on a hover, by its state. */
function titleOf(state: BossState, name: string, leftMs: number): string {
  switch (state) {
    case 'killed':
      return t('cards.map.boss.killed', { name, clock: clockText(leftMs / 1000) });
    case 'due':
      return t('cards.map.boss.due', { name });
    case 'unknown':
      return t('cards.map.boss.unknown', { name });
    default: {
      const never: never = state;
      return never;
    }
  }
}

/** A boss's mark in one of its states, on the map and in its key alike. */
export function BossMark({
  at,
  r,
  share,
  state,
  title
}: {
  at: { x: number; y: number };
  r: number;
  share: number;
  state: BossState;
  title?: string;
}) {
  return (
    <g className="map-boss" data-state={state}>
      {title !== undefined && <title>{title}</title>}
      {state === 'due' && <circle className="map-boss-beat" cx={at.x} cy={at.y} r={r * 1.5} />}
      <circle className="map-boss-face" cx={at.x} cy={at.y} r={r} />
      {state === 'killed' && (
        <circle
          className="map-boss-clock"
          cx={at.x}
          cy={at.y}
          pathLength={100}
          r={r * 1.3}
          strokeDasharray={`${round(share * 100)} 100`}
          transform={`rotate(-90 ${at.x} ${at.y})`}
        />
      )}
      <MapGlyph name={state === 'killed' ? 'skull' : 'crown'} size={r * 1.36} x={at.x} y={at.y} />
    </g>
  );
}
