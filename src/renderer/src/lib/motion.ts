/** Whether the system asks a window for reduced motion: the portrait holds its lean and a room its loop still. */
export function motionReduced(view: Window = window): boolean {
  return view.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
