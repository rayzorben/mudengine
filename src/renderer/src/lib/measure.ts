/**
 * The two sizes everything placed over the window is placed from: its own box
 * and the window. One reading each, shared by the slide-outs, the popups and
 * the game view's tip.
 */
import { viewOf } from './dom';
import type { Size } from './menu';

/**
 * An element's laid-out size. `getBoundingClientRect` reads an entrance
 * animation's scale as well, and a panel measured 3% small is placed that much
 * past the window's edge.
 */
export const sizeOf = (node: HTMLElement): Size => ({
  width: node.offsetWidth,
  height: node.offsetHeight
});

/** The window `of` is drawn in, which for a card in a window of its own is that window. */
export const viewportNow = (of?: Node | null): Size => {
  const view = viewOf(of);
  return { width: view.innerWidth, height: view.innerHeight };
};
