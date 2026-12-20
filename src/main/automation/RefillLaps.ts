/*
 * A `byRefill` loop's lap count: a lap is every stop with a regen visited
 * once, since a choice made by clock passes no point in the list that marks a
 * round. Any other loop keeps the list's own count (`dueStop`'s `lapped`).
 */
import type { Loop } from '../../shared/loops';

export class RefillLaps {
  private visited = new Set<number>();

  /** A new run or another loop. */
  reset(): void {
    this.visited.clear();
  }

  /** Whether walking to stop `index` completes a lap; `scanned` is the list's own answer. */
  lapped(loop: Loop, index: number, scanned: boolean): boolean {
    const clocked = [...loop.stops.keys()].filter((at) => loop.stops[at]?.every !== undefined);
    if (loop.byRefill !== true || clocked.length === 0) return scanned;
    this.visited.add(index);
    if (!clocked.every((at) => this.visited.has(at))) return false;
    this.visited.clear();
    return true;
  }
}
