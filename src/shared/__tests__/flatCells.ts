/**
 * Cells built by hand for a test, on a realm that is flat: each exit leads to
 * the room in the square it points at, and nowhere when that square is empty.
 * A test about a realm that is not flat states `to` itself.
 */
import { STEP, type MapCell } from '../map';

export function flatCells(cells: ReadonlyArray<Omit<MapCell, 'to'>>): MapCell[] {
  const at = new Map(cells.map((cell) => [`${cell.gx},${cell.gy}`, cell.id]));
  return cells.map((cell) => {
    const to: MapCell['to'] = {};
    for (const direction of cell.exits) {
      const step = STEP[direction];
      const there = step ? at.get(`${cell.gx + step.dx},${cell.gy + step.dy}`) : undefined;
      if (there !== undefined) to[direction] = there;
    }
    return { ...cell, to };
  });
}
