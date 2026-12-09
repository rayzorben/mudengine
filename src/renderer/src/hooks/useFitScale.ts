/**
 * The scale at which something drawn `natural` px wide fits the element's
 * width, never above 1: the game view's paper doll on a Self card narrower
 * than the panel it was laid out for. Measured on resize, never in a render.
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

import { watchSize } from '../lib/dom';

export function useFitScale<T extends HTMLElement>(natural: number): [RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const node = ref.current;
    if (node === null) return;
    const measure = (): void => {
      const width = node.clientWidth;
      if (width > 0) setScale(Math.min(1, width / natural));
    };
    measure();
    return watchSize([node], measure);
  }, [natural]);
  return [ref, scale];
}
