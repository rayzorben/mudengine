/**
 * The time now, stepped on the readout's own clock (`clockTickMs`): a card
 * that shows how long ago something was owns its interval, and nothing else
 * redraws for it. `mudengine-ui` › *A clock is the readout's*.
 */
import { useEffect, useState } from 'react';

import { tuning } from '../lib/tuning';

export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), tuning().clockTickMs);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
