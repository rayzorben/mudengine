/**
 * Health over the last stretch of play, as the Self card's trace draws it:
 * one sample each time the share of health moves or becomes unknown, kept
 * while it is inside the window, and drawn as steps, since health holds
 * between prompts. An unknown stretch is a gap. Pure; the hook that collects
 * is `useVitalTrace`.
 */

/** Health as a share of its maximum from `at` epoch ms; null while unknown. */
export interface TraceSample {
  at: number;
  share: number | null;
}

/**
 * `samples` with `share` at `at` added, less what fell out of the window. The
 * newest sample from before the window is kept, so the line starts at the
 * window's left edge at the health it had then. Unmoved, it is `samples`.
 */
export function withSample(
  samples: readonly TraceSample[],
  at: number,
  share: number | null,
  keepMs: number
): readonly TraceSample[] {
  const last = samples[samples.length - 1];
  const moved = last === undefined ? share !== null : last.share !== share;
  const all = moved ? [...samples, { at, share }] : samples;
  const from = at - keepMs;
  const inside = all.findIndex((sample) => sample.at >= from);
  if (inside === -1) return all.slice(-1);
  return inside === 0 ? all : all.slice(inside - 1);
}

/**
 * The trace as an SVG path in a `width` by `height` box, the window's right
 * edge at `now`; null with nothing to draw. Full health is the top.
 */
export function tracePath(
  samples: readonly TraceSample[],
  now: number,
  spanMs: number,
  width: number,
  height: number
): string | null {
  const x = (at: number): number =>
    Math.max(0, Math.min(width, ((at - (now - spanMs)) / spanMs) * width));
  const y = (share: number): number => (1 - Math.max(0, Math.min(1, share))) * height;
  const parts: string[] = [];
  let drawing = false;
  for (const sample of samples) {
    if (sample.share === null) {
      if (drawing) parts.push(`H${x(sample.at)}`);
      drawing = false;
    } else if (drawing) {
      parts.push(`H${x(sample.at)} V${y(sample.share)}`);
    } else {
      parts.push(`M${x(sample.at)} ${y(sample.share)}`);
      drawing = true;
    }
  }
  if (drawing) parts.push(`H${width}`);
  return parts.length === 0 ? null : parts.join(' ');
}
