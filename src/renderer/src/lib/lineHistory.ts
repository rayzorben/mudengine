/**
 * Up and Down through the lines a player entered, newest first, as the Talk
 * box and the console both walk them. `at` is where the arrows are: `-1` is
 * the line being typed. Up stops at the oldest line; Down past the newest
 * empties the line. Pure: each owner keeps its own list.
 */

/** `history` with `line` at its front, unless it is already there: a line entered twice running is one entry. */
export function remembered(
  history: readonly string[],
  line: string,
  limit: number
): readonly string[] {
  return history[0] === line ? history : [line, ...history].slice(0, limit);
}

/** Where the arrows are after one step back (`1`, Up) or forward (`-1`, Down). */
export function recalled(at: number, step: 1 | -1, length: number): number {
  return Math.min(Math.max(at + step, -1), length - 1);
}
