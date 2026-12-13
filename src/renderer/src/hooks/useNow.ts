/**
 * The time now, stepped on the readout's own clock (`clockTickMs`): a card
 * whose figures move with time owns its interval, and nothing else redraws
 * for it. `mudengine-ui` › *A clock is the readout's*.
 */
import { useEffect, useRef, useState } from 'react';

import { AGO_GRAIN_SECONDS } from '../lib/players';
import { tuning } from '../lib/tuning';

export interface NowOptions {
  /** How often the time steps; `clockTickMs` when absent. */
  stepMs?: number;
  /** False holds the time where it was, for a readout with nothing counting. */
  ticking?: boolean;
}

export function useNow({ stepMs, ticking = true }: NowOptions = {}): number {
  const step = stepMs ?? tuning().clockTickMs;
  const [now, setNow] = useState(Date.now);
  // Whether the clock has been held since it was read, so only a restart reads it again.
  const held = useRef(!ticking);
  useEffect(() => {
    if (!ticking) {
      held.current = true;
      return;
    }
    // A clock held while nothing counted would otherwise start a step behind.
    if (held.current) setNow(Date.now());
    held.current = false;
    const timer = setInterval(() => setNow(Date.now()), step);
    return () => clearInterval(timer);
  }, [step, ticking]);
  return now;
}

/**
 * The time an `ago` is read against, stepped at its finest grain: a finer step
 * redraws a table without changing a word of it, and a coarser one leaves
 * `just now` standing over a find from half a minute ago.
 */
export function useAgoNow(ticking = true): number {
  return useNow({ stepMs: AGO_GRAIN_SECONDS * 1000, ticking });
}
