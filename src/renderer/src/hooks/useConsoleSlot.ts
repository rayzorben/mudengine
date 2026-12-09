/**
 * Draws the terminal stack over the console card's body on the card desktop.
 *
 * The terminals are never moved into another element: xterm keeps its
 * canvas, scrollback and parser state only while its element stays where it
 * was mounted (the game view's rule). So the console card holds an empty slot
 * (`data-console-slot`) and the stack, still a child of the workspace, is
 * positioned over it through `--slot-*` on the workspace. Measured after each
 * layout commit, on a resize and on a scroll of the rail, never in a render.
 */
import { useLayoutEffect, type RefObject } from 'react';

const VARS = [
  '--slot-x',
  '--slot-y',
  '--slot-w',
  '--slot-h',
  '--slot-clip-top',
  '--slot-clip-bottom'
] as const;

/**
 * How much of the slot the rail does not show, above under its head and below
 * its foot: the stack is outside the rail's scroller, so it is clipped by hand
 * where the console card has scrolled. Nothing on a float.
 */
function hidden(slot: DOMRect, floats: boolean): { top: number; bottom: number } {
  const rail = document.querySelector('.workspace > .rail');
  if (floats || !rail) return { top: 0, bottom: 0 };
  const seen = rail.getBoundingClientRect();
  const head = rail.querySelector('.card-rail-head')?.getBoundingClientRect().bottom ?? seen.top;
  return {
    top: Math.min(slot.height, Math.max(0, head - slot.top)),
    bottom: Math.min(slot.height, Math.max(0, slot.bottom - seen.bottom))
  };
}

export function useConsoleSlot(
  workspace: RefObject<HTMLElement>,
  on: boolean,
  /** Changes whenever a card is placed, floated or moved: the layout object. */
  laidOut: unknown
): void {
  useLayoutEffect(() => {
    const box = workspace.current;
    if (!box) return;
    if (!on) {
      for (const name of VARS) box.style.removeProperty(name);
      delete box.dataset['consolePlaced'];
      delete box.dataset['consoleFloats'];
      return;
    }
    let frame = 0;
    const place = (): void => {
      frame = 0;
      const slot = box.querySelector<HTMLElement>('[data-console-slot]');
      const outer = box.getBoundingClientRect();
      const inner = slot?.getBoundingClientRect();
      // No slot drawn yet, or one with no size: the stack stays in its track.
      if (!slot || !inner || inner.width === 0 || inner.height === 0) {
        delete box.dataset['consolePlaced'];
        return;
      }
      const floats = slot.closest('.float-layer') !== null;
      const clip = hidden(inner, floats);
      const values = [
        inner.left - outer.left,
        inner.top - outer.top,
        inner.width,
        inner.height,
        clip.top,
        clip.bottom
      ].map((px) => `${Math.round(px)}px`);
      VARS.forEach((name, i) => {
        if (box.style.getPropertyValue(name) !== values[i]) box.style.setProperty(name, values[i]!);
      });
      box.dataset['consolePlaced'] = 'true';
      box.dataset['consoleFloats'] = floats ? 'true' : 'false';
    };
    const soon = (): void => {
      if (frame === 0) frame = requestAnimationFrame(place);
    };
    place();
    const sized = new ResizeObserver(soon);
    sized.observe(box);
    const slot = box.querySelector<HTMLElement>('[data-console-slot]');
    if (slot) sized.observe(slot);
    // A scroll does not bubble: heard in capture, from the rail's scroller.
    window.addEventListener('scroll', soon, true);
    return () => {
      cancelAnimationFrame(frame);
      sized.disconnect();
      window.removeEventListener('scroll', soon, true);
    };
  }, [workspace, on, laidOut]);
}
