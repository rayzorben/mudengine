/**
 * What is wrong with a loop file, said by key and line rather than by a
 * silent drop: the loop builder's YAML view underlines each one where it is.
 *
 * Two halves fill it. `readLoop` (`loops.ts`) says what the file itself gets
 * wrong; main's `checkLoop` says what only the realm can (a room shared by
 * several, an item that does not exist). The copy for each code is the
 * renderer's (`cards.builder.problem.*`), so this holds codes and the figures
 * a message needs, never words. Pure and dependency-free like all of `shared/`.
 */

export type LoopProblemCode =
  | 'notLoop'
  | 'name'
  | 'stops'
  | 'unknownKey'
  | 'boolean'
  | 'text'
  | 'stopShape'
  | 'room'
  | 'linger'
  | 'every'
  | 'stay'
  | 'stayNoClock'
  | 'rest'
  | 'attack'
  | 'restatesDefault'
  | 'stopBefore'
  | 'stash'
  | 'stashEmpty'
  | 'stashNothing'
  | 'stashLair'
  | 'commands'
  | 'commandMoves'
  | 'avoid'
  | 'avoidStop'
  | 'throughStop'
  | 'avoidWalked'
  | 'arriveAfter'
  | 'passThrough'
  | 'passBelow'
  | 'supplies'
  | 'sameRoom'
  | 'roomSeveral'
  | 'roomNone'
  | 'itemNone';

export type ProblemSeverity = 'error' | 'warning';

/** An error stops a save; a warning is said and saved anyway. One table, so the two never disagree. */
const SEVERITY: Readonly<Record<LoopProblemCode, ProblemSeverity>> = {
  notLoop: 'error',
  name: 'error',
  stops: 'error',
  unknownKey: 'error',
  boolean: 'error',
  text: 'error',
  stopShape: 'error',
  room: 'error',
  linger: 'error',
  every: 'error',
  stay: 'error',
  stayNoClock: 'warning',
  rest: 'error',
  attack: 'error',
  restatesDefault: 'warning',
  stopBefore: 'error',
  stash: 'error',
  stashEmpty: 'warning',
  stashNothing: 'warning',
  stashLair: 'warning',
  commands: 'error',
  commandMoves: 'error',
  avoid: 'error',
  avoidStop: 'error',
  throughStop: 'error',
  avoidWalked: 'warning',
  arriveAfter: 'error',
  passThrough: 'error',
  passBelow: 'error',
  supplies: 'error',
  sameRoom: 'warning',
  roomSeveral: 'error',
  roomNone: 'error',
  itemNone: 'error'
};

/** Where in the file: `['stops', 3, 'stash', 0]`. */
export type ProblemPath = readonly (string | number)[];

export interface LoopProblem {
  path: ProblemPath;
  code: LoopProblemCode;
  severity: ProblemSeverity;
  /** The figures the message names: the key, the room, the count. */
  detail: Readonly<Record<string, string | number>>;
  /** A replacement the editor may offer for the value at `path`, such as the room with its `map/room`. */
  fix?: string;
}

export function loopProblem(
  path: ProblemPath,
  code: LoopProblemCode,
  detail: Readonly<Record<string, string | number>> = {},
  fix?: string
): LoopProblem {
  return { path, code, severity: SEVERITY[code], detail, ...(fix === undefined ? {} : { fix }) };
}

export type ProblemReport = (problem: LoopProblem) => void;

/** For a reader that only wants the loop: every problem is dropped, which is what loading a file does. */
export const UNREPORTED: ProblemReport = () => {};

export const isError = (problem: LoopProblem): boolean => problem.severity === 'error';
