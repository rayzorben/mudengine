/**
 * The `window` the route panel's tests stand in: a frame, key listeners and
 * the timers.
 */
export function stubRouteWindow(): void {
  const g = globalThis as unknown as { window?: object };
  g.window ??= {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout,
    clearTimeout
  };
}
