/**
 * Where one of the character's corpses lies, drawn over the room until the
 * character walks back into it (`CharacterState.corpses`, the user,
 * 2026-11-30): a glow, a ring, two rings pulsing out of it, and a gravestone
 * on a pin above the room. The loudest mark on the map after the `you` ring,
 * in the one hue the map does not already spend (`--mark-corpse`), because
 * the room is somewhere the player has to go back to. Reduced motion stops
 * the pulse and keeps the rest. See `mudengine-ui` › `parts/map.md`.
 */
import { useId } from 'react';
import { tuning } from '../lib/tuning';

/** The other parts, in map units from the room's centre; the ring is `MARKS.corpse` (`lib/mapPicture.ts`). */
const PARTS = {
  glow: 14,
  pulse: 2.4,
  pulseStroke: 0.8,
  pinTop: 12,
  head: 4.6,
  headStroke: 0.8,
  stalk: 0.7
} as const;

/**
 * The gravestone, drawn into a head of radius `r` at the origin: a stone with
 * a rounded top and a cross cut out of it in the card's colour.
 */
function Gravestone({ r }: { r: number }) {
  const w = r * 0.5;
  const top = -r * 0.15;
  return (
    <>
      <path
        className="map-corpse-stone"
        d={`M ${-w} ${r * 0.6} V ${top} A ${w} ${w} 0 0 1 ${w} ${top} V ${r * 0.6} Z`}
      />
      <rect
        className="map-corpse-cut"
        height={r * 0.7}
        width={r * 0.14}
        x={-r * 0.07}
        y={-r * 0.45}
      />
      <rect
        className="map-corpse-cut"
        height={r * 0.14}
        width={r * 0.5}
        x={-r * 0.25}
        y={-r * 0.27}
      />
    </>
  );
}

/**
 * The mark at `x`,`y`, scaled by `scale`: the map draws it no smaller than at
 * the middle of the zoom slider, so it is still found zoomed far out.
 */
export function CorpseMark({
  ring,
  scale,
  x,
  y
}: {
  /** How far past the room's radius the ring sits, and its stroke. */
  ring: { over: number; stroke: number };
  scale: number;
  x: number;
  y: number;
}) {
  const glow = useId();
  const r = tuning().mapRoomRadius;
  return (
    <g className="map-corpse" data-kind="corpse" transform={`translate(${x} ${y}) scale(${scale})`}>
      <defs>
        <radialGradient id={glow}>
          <stop className="map-corpse-glow-in" offset="0" />
          <stop className="map-corpse-glow-out" offset="1" />
        </radialGradient>
      </defs>
      <circle cx="0" cy="0" fill={`url(#${glow})`} r={PARTS.glow} />
      <circle
        className="map-corpse-ring"
        cx="0"
        cy="0"
        r={r + ring.over}
        strokeWidth={ring.stroke}
      />
      {[0, 1].map((beat) => (
        <circle
          className="map-corpse-pulse"
          cx="0"
          cy="0"
          data-beat={beat}
          key={beat}
          r={r + PARTS.pulse}
          strokeWidth={PARTS.pulseStroke}
        />
      ))}
      <line
        className="map-corpse-stalk"
        strokeWidth={PARTS.stalk}
        x1="0"
        x2="0"
        y1={-r}
        y2={-PARTS.pinTop + PARTS.head}
      />
      <g transform={`translate(0 ${-PARTS.pinTop})`}>
        <circle
          className="map-corpse-head"
          cx="0"
          cy="0"
          r={PARTS.head}
          strokeWidth={PARTS.headStroke}
        />
        <Gravestone r={PARTS.head * 1.3} />
      </g>
    </g>
  );
}

/** The key's picture: the room and the pin, without the glow or the pulse. */
export function CorpseKey() {
  return (
    <svg aria-hidden="true" className="key map-corpse" viewBox="-6 -9 12 15">
      <rect className="map-shape" height="6" rx="1.1" width="6" x="-3" y="-3" />
      <line className="map-corpse-stalk" strokeWidth="0.6" x1="0" x2="0" y1="-3" y2="-4.5" />
      <g transform="translate(0 -6.5)">
        <circle className="map-corpse-head" cx="0" cy="0" r="2.2" strokeWidth="0.5" />
        <Gravestone r={2.9} />
      </g>
    </svg>
  );
}
