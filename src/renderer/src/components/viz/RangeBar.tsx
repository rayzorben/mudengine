/**
 * Where a figure has been on its scale: a band from the least to the most it
 * read, and a mark at its mean. The scale runs from `floor` to `top`; with no
 * room between them the band is the whole track. The figures go in `label`
 * and in words beside the bar. See `mudengine-ui` › `parts/viz.md`.
 */
import { memo } from 'react';

import type { VizTone } from './tones';

function RangeBar({
  least,
  most,
  mean,
  floor,
  top,
  tone,
  label
}: {
  least: number;
  most: number;
  mean: number;
  floor: number;
  top: number;
  tone: VizTone;
  label: string;
}) {
  const room = top - floor;
  const at = (value: number): number =>
    room > 0 ? Math.min(100, Math.max(0, ((value - floor) / room) * 100)) : 0;
  const from = room > 0 ? at(least) : 0;
  const to = room > 0 ? at(most) : 100;
  return (
    <div aria-label={label} className="range" data-tone={tone} role="img" title={label}>
      <span className="range-band" style={{ left: `${from}%`, width: `${to - from}%` }} />
      <span className="range-mean" style={{ left: `${room > 0 ? at(mean) : 50}%` }} />
    </div>
  );
}

export default memo(RangeBar);
