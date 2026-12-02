/**
 * A count of how often any of these elements changed size, for a panel that
 * places itself from its own box. A picture loading or a row of buttons
 * arriving makes a panel taller after it was placed, and no caller's list of
 * reasons names every one, so the box is watched. See `mudengine-ui` › tables.
 */
import { useEffect, useState, type RefObject } from 'react';

export function useResizes(
  /** A fixed-length list of refs, each attached by the time effects run. */
  elements: readonly RefObject<HTMLElement | null>[],
  /** Stops watching, while something else is deciding the size. */
  paused = false
): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (paused || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setCount((seen) => seen + 1));
    for (const element of elements) {
      if (element.current !== null) observer.observe(element.current);
    }
    return () => observer.disconnect();
    // The refs are spread, so the list's length must not change between renders.
  }, [paused, ...elements]);

  return count;
}
