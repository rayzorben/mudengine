/**
 * The route list's shape: which steps read the same and fold into one row.
 *
 * *Slum Street, Slum Street, Slum Street* is one row saying `×3` (todo 01,
 * 2026-09-10): a corridor of one name is the reader scrolling past the same
 * word, and the row that matters is the one where the name — or the chip
 * beside it — changes. Pure, so the folding can be asserted without a DOM.
 *
 * See `mudengine-ui` › *A trap is a shape, and the route list counts them at
 * its head*.
 */
import type { RouteStep } from '@shared/world';
import { tuning } from './tuning';

/**
 * What a step's gate is called on its chip: the obstacle's label, which
 * carries the price a toll charges, else the requirement's kind. Null where
 * the step is ungated.
 */
export function gateWord(step: RouteStep): string | null {
  return step.obstacle?.label ?? step.requirement?.kind ?? null;
}

/**
 * How hard a lair, or the worst of a stretch's lairs, is drawn: `deadly` only
 * where main said so (`RouteStep.deadly`, `tuning.world.deadlyShare`), `heavy`
 * at `tuning().routeHeavyShare` of the bar or more, else `light`. Null where
 * no figure was weighed, which is never drawn as light.
 */
export type LairGrade = 'deadly' | 'heavy' | 'light';

export function shareGrade(share: number | null, deadly: boolean): LairGrade | null {
  if (deadly) return 'deadly';
  if (share === null) return null;
  return share >= tuning().routeHeavyShare ? 'heavy' : 'light';
}

/** A grade's tone where it is said in words: red only where main expects it to kill, amber when heavy. */
export const GRADE_TONE: Record<LairGrade, 'bad' | 'warn' | undefined> = {
  deadly: 'bad',
  heavy: 'warn',
  light: undefined
};

export function lairGrade(step: RouteStep): LairGrade | null {
  return shareGrade(step.danger ?? null, step.deadly === true);
}

/** A run of consecutive steps, `count` long from `start`. One is a plain step. */
export interface StepRun {
  start: number;
  count: number;
}

/**
 * What a step's row shows besides its command: the room and every chip. Two
 * steps with the same signature draw the same row, so they fold; a trap, a
 * lair figure or a different hazard share keeps its own line, because a chip
 * that folded into a neighbour's row is a chip the reader never sees.
 *
 * The figures are rounded exactly as the chips draw them, so what folds is
 * what would have read identically — never two rooms whose shares differ in
 * a digit the chip does not show.
 */
/**
 * What waits in the room a step enters, as its chip says it: a lair, or a room
 * with no lair that monsters were timed walking into (`stepRoad`), and the
 * share of the bar a pass takes, at least 1%; deadly; or nothing.
 */
export function stepDanger(
  step: RouteStep
): { kind: 'deadly' } | { kind: 'lair' | 'road'; percent: number } | null {
  if (step.danger === undefined) return null;
  if (step.deadly === true) return { kind: 'deadly' };
  return {
    kind: step.lair === true ? 'lair' : 'road',
    percent: Math.max(1, Math.round(step.danger * 100))
  };
}

export function stepSignature(step: RouteStep): string {
  const gate = gateWord(step) ?? '';
  const hazard =
    step.hazardKind !== undefined
      ? step.hazardKind
      : step.hazard === undefined
        ? ''
        : step.hazard * 100 < 1
          ? '<1'
          : String(Math.round(step.hazard * 100));
  const danger = stepDanger(step);
  const lair =
    danger === null ? '' : danger.kind === 'deadly' ? 'deadly' : `${danger.kind}${danger.percent}`;
  // And the kept-out word, so a step wearing it keeps its own row (todo 806).
  return [step.name, gate, hazard, lair, step.keptOut ?? ''].join('|');
}

/** Consecutive steps with one signature, as runs, in order. */
export function runsOf(signatures: readonly string[]): StepRun[] {
  const runs: StepRun[] = [];
  for (const [index, signature] of signatures.entries()) {
    const last = runs[runs.length - 1];
    if (last !== undefined && signatures[last.start] === signature) last.count += 1;
    else runs.push({ start: index, count: 1 });
  }
  return runs;
}

/**
 * The commands of a folded run, compactly: `s ×3` where they are all one
 * word, and the words in order where they are not (`n n e`).
 */
export function commandsOf(steps: readonly RouteStep[]): string {
  const words = steps.map((step) => step.command);
  if (words.length > 1 && words.every((word) => word === words[0])) {
    return `${words[0]} ×${words.length}`;
  }
  return words.join(' ');
}

/**
 * The rooms a way crosses into a kept-out word from (todo 23): the room each
 * way in leaves, named once, in order; null for the room the walk starts in,
 * which the route does not name. The card says *at Dragon's Teeth Hills*, so
 * a way through a different vortex than the reader expected is in view.
 */
export function keptOutRooms(steps: readonly RouteStep[]): Array<string | null> {
  const rooms: Array<string | null> = [];
  steps.forEach((step, index) => {
    // The way in only: a word a room's name says flags every step inside it.
    if (step.keptOut === undefined || steps[index - 1]?.keptOut !== undefined) return;
    const from = index === 0 ? null : (steps[index - 1]?.name ?? null);
    if (!rooms.includes(from)) rooms.push(from);
  });
  return rooms;
}
