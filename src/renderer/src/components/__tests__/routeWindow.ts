/**
 * The `window` the route panel's tests stand in: a frame, key listeners, the
 * timers, and the options file's bridge the map reads its style from
 * (`useMapStyle`), answering nothing so the default style is drawn.
 */
export function stubRouteWindow(): void {
  const g = globalThis as unknown as { window?: object };
  g.window ??= {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout,
    clearTimeout,
    mudengine: { onConfig: () => () => undefined, getConfig: () => new Promise(() => undefined) }
  };
}
