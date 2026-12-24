/**
 * An element's laid-out size, re-measured whenever that changes. A
 * `ResizeObserver` rather than a window resize listener: a float is resized
 * without the window changing at all, and a splitter drag changes the rail's
 * width with the window fixed. The laid-out size, never the drawn rectangle:
 * a dialog scales in as it opens (`palette-in`), which the observer does not
 * see end, and the route panel's map kept 98% of its box.
 */
import { useLayoutEffect, useState, type RefObject } from 'react';

import { watchSize } from '../lib/dom';
import type { Box } from '../lib/mapView';

const NO_BOX: Box = { width: 0, height: 0 };

export function useBoxSize(box: RefObject<HTMLElement | null>): Box {
  const [size, setSize] = useState<Box>(NO_BOX);
  useLayoutEffect(() => {
    const node = box.current;
    if (node === null) return;
    const measure = (): void => {
      const { offsetWidth: width, offsetHeight: height } = node;
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height }
      );
    };
    measure();
    return watchSize([node], measure);
  }, [box]);
  return size;
}
