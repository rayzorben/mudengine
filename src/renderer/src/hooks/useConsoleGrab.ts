/**
 * The game view's console moved by hand (user, 2026-12-08): open by its bar,
 * shut by its thumbnail, where a press without a drag opens it. While the
 * pointer moves, the console's box is written on `.app` itself, which is what
 * `useGameView` places it by, so the window does not redraw per move; the
 * release keeps the spot (`useConsoleSpots`), said in the activity log first.
 * It stays whole in the window: the consoles never leave it.
 */
import { useCallback, useEffect, useRef, type PointerEvent } from 'react';

import { documentOf, viewOf } from '../lib/dom';
import { followPointer, takesHold } from '../lib/followPointer';
import { placedBox, type ConsoleSpots } from '../lib/gameDock';
import { tuning } from '../lib/tuning';
import type { GameConsoleControls } from './useGameView';

export function useConsoleGrab(
  which: keyof ConsoleSpots,
  controls: Pick<GameConsoleControls, 'moveTo' | 'openConsole'>,
  record: (change: string) => void
): (event: PointerEvent<HTMLElement>) => void {
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const { moveTo, openConsole } = controls;
  return useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (!takesHold(event)) return;
      const stack = documentOf(event.currentTarget).querySelector<HTMLElement>('.terminal-stack');
      const app = stack?.closest<HTMLElement>('.app');
      if (!stack || !app) return;
      event.preventDefault();
      const view = viewOf(stack);
      const { left, top, width, height } = stack.getBoundingClientRect();
      const at = (dx: number, dy: number) =>
        placedBox(
          { left, top, width, height },
          { left: left + dx, top: top + dy },
          view.innerWidth,
          view.innerHeight
        );
      // What `useGameView` wrote, put back if the drag comes to nothing.
      const was = {
        left: app.style.getPropertyValue('--console-left'),
        top: app.style.getPropertyValue('--console-top')
      };
      const put = (box: { left: string; top: string }): void => {
        app.style.setProperty('--console-left', box.left);
        app.style.setProperty('--console-top', box.top);
      };
      const putAt = (dx: number, dy: number): void => {
        const box = at(dx, dy);
        put({ left: `${box.left}px`, top: `${box.top}px` });
      };
      const done = (): void => {
        stop.current = null;
        delete app.dataset['consoleDrag'];
      };
      stop.current?.();
      const unfollow = followPointer(event, tuning().dragSlop, {
        moved: (dx, dy) => {
          app.dataset['consoleDrag'] = 'true';
          putAt(dx, dy);
        },
        dropped: (dx, dy) => {
          done();
          const box = at(dx, dy);
          record(`console (${which}): moved to ${box.left},${box.top}`);
          moveTo(which, { left: box.left, top: box.top });
        },
        pressed: () => {
          done();
          if (which === 'shut') openConsole();
        },
        cancelled: () => {
          done();
          put(was);
        }
      });
      // Gone mid-drag (the view switched away): nothing is kept, and the console eases again.
      stop.current = () => {
        unfollow();
        done();
      };
    },
    [which, moveTo, openConsole, record]
  );
}
