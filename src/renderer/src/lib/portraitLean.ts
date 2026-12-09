/**
 * How far the drawn portrait leans with the pointer (Ray, 2026-12-08: a 3D
 * feel in the viewer). Pure, for `usePortraitLean` and its test. Points are
 * pixels from the box's centre.
 */

export interface Lean {
  /** Degrees about the horizontal axis (CSS `rotateX`): positive tips the top away. */
  readonly x: number;
  /** Degrees about the vertical axis (CSS `rotateY`): positive tips the right side away. */
  readonly y: number;
  /** Where the light falls, as percentages of the box. */
  readonly glare: { readonly x: number; readonly y: number };
}

/**
 * The lean with the pointer at `at` in a box of `width` by `height`: the side
 * under the pointer dips away, as a card pressed with a finger does, by
 * at most `mostDeg` at the box's edge.
 */
export function leanAt(
  at: { x: number; y: number },
  box: { width: number; height: number },
  mostDeg: number
): Lean {
  const across = box.width > 0 ? Math.max(-1, Math.min(1, at.x / (box.width / 2))) : 0;
  const down = box.height > 0 ? Math.max(-1, Math.min(1, at.y / (box.height / 2))) : 0;
  return {
    x: down === 0 ? 0 : -down * mostDeg,
    y: across * mostDeg,
    glare: { x: 50 + across * 50, y: 50 + down * 50 }
  };
}
