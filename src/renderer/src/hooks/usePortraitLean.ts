/**
 * The drawn portrait leaning after the pointer (`lib/portraitLean.ts`). The
 * lean is CSS variables on the stage, written once a frame, so a pointer move
 * draws no React render. Under reduced motion it stays flat.
 */
import { useCallback, useEffect, useRef, type PointerEvent } from 'react';

import { leanAt, type Lean } from '../lib/portraitLean';
import { tuning } from '../lib/tuning';

const STILL = '(prefers-reduced-motion: reduce)';

export interface PortraitLean {
  onPointerMove(event: PointerEvent<HTMLElement>): void;
  onPointerLeave(event: PointerEvent<HTMLElement>): void;
}

function write(node: HTMLElement, lean: Lean | null): void {
  node.style.setProperty('--tilt-x', String(lean?.x ?? 0));
  node.style.setProperty('--tilt-y', String(lean?.y ?? 0));
  node.style.setProperty('--glare-x', `${lean?.glare.x ?? 50}%`);
  node.style.setProperty('--glare-y', `${lean?.glare.y ?? 50}%`);
  node.toggleAttribute('data-leaning', lean !== null);
}

export function usePortraitLean(): PortraitLean {
  const frame = useRef<number | null>(null);
  const toward = useCallback((node: HTMLElement, lean: Lean | null) => {
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null;
      write(node, lean);
    });
  }, []);
  useEffect(
    () => () => {
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    },
    []
  );
  return {
    onPointerMove: (event) => {
      if (window.matchMedia(STILL).matches) return;
      const node = event.currentTarget;
      const rect = node.getBoundingClientRect();
      const at = {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2
      };
      toward(node, leanAt(at, rect, tuning().portraitLeanDeg));
    },
    onPointerLeave: (event) => toward(event.currentTarget, null)
  };
}
