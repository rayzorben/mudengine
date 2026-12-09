/**
 * The Self card's health trace: a sample each time the share of health moves
 * or becomes unknown, kept for `selfTraceMs`, on the readout's own clock
 * (`useNow`). Collected while the card is drawn; before that the trace is
 * empty, never a flat full line.
 */
import { useEffect, useState } from 'react';

import { tuning } from '../lib/tuning';
import { withSample, type TraceSample } from '../lib/vitalTrace';
import { useNow } from './useNow';

export function useVitalTrace(share: number | null): {
  samples: readonly TraceSample[];
  now: number;
} {
  const [samples, setSamples] = useState<readonly TraceSample[]>([]);
  useEffect(() => {
    const at = Date.now();
    setSamples((held) => withSample(held, at, share, tuning().selfTraceMs));
  }, [share]);
  const now = useNow();
  // A sample newer than the clock's last step is drawn at the right edge, not past it.
  return { samples, now: Math.max(now, samples[samples.length - 1]?.at ?? now) };
}
