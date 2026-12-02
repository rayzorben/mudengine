/**
 * The two sizes everything placed over the window is placed from: its own box
 * and the window. One reading each, shared by the slide-outs, the popups and
 * the game view's tip.
 */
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

export const viewportNow = (): Size => ({ width: window.innerWidth, height: window.innerHeight });
