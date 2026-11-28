/**
 * What the pack's weight costs a loop, for the Loop card to say.
 *
 * Every kill lands on a round, so a leg costs whole rounds: the steps to the
 * next stop either fit before the round or the kill waits for the one after.
 * GreaterMUD waits longer before a move the heavier the pack (`moveDelayMs`),
 * and Rayzor's three-step legs missed the round by 0.35s at 57% (OCI,
 * 2026-11-27). The formula is only trusted where the character's own measured
 * step fits it at the load it carries: Festus walks at 1.04s at any load.
 * Nothing here is sent. See `mudengine-automation` › parts/loops.md › *The
 * Loop card says what the load costs*.
 */
import type { Coins } from './character';
import { coinWeight, coinWeightChanged } from './coins';
import { moveDelayMs } from './hunting';

/** How far the measured step may sit from the formula and still be read as the formula's, ms. */
const FIT_MS = 150;
/** From the last step landing to the attack being taken, ms: what a leg needs besides its steps. */
const ARRIVAL_MS = 100;

export interface LoadCostInput {
  /** The usual step as measured, send to arrival (`StepTimes.usual`). */
  stepMs: number | null;
  /** The round's period as measured (`RoundClock`). */
  roundMs: number | null;
  encumbrance: number | null;
  encumbranceMax: number | null;
  /** Steps each leg of the loop took as walked (`LoopProgress.legSteps`). */
  legSteps: readonly number[];
  coins: Coins;
}

/** A lighter pack that brings legs inside one round fewer. */
export interface LighterLoad {
  /** The least weight to shed for it. */
  weight: number;
  /** How many of the loop's known legs take a round fewer at that weight. */
  legs: number;
  /** What changing the coins for the fewest that hold the same money sheds, when it is anything. */
  coins: { weight: number; enough: boolean } | null;
}

export interface LoadCost {
  stepMs: number;
  roundMs: number;
  /** The part of the step that is the pack's weight; null where the step does not fit the formula. */
  loadMs: number | null;
  /** The loop's legs whose steps are known. */
  legs: number;
  lighter: LighterLoad | null;
}

/** The formula's step at this weight, the plain figure before latency and Quickness. */
function formulaMs(encumbrance: number, encumbranceMax: number): number {
  return moveDelayMs(encumbrance, encumbranceMax, 'greatermud', Number.NaN);
}

/** Rounds a leg of `steps` takes from one kill to the next. */
export function legRounds(steps: number, stepMs: number, roundMs: number): number {
  return Math.max(1, Math.ceil((steps * stepMs + ARRIVAL_MS) / roundMs));
}

/** The heaviest pack at which a step takes `stepMs` or less, or null when no weight does. */
function weightForStep(stepMs: number, offsetMs: number, encumbranceMax: number): number | null {
  const loadMs = stepMs - offsetMs - formulaMs(0, encumbranceMax);
  if (loadMs < 0) return null;
  return Math.floor(Math.sqrt(loadMs / 2000) * encumbranceMax);
}

/** What the load costs this loop, or null while the step or the round is unmeasured. */
export function loadCost(input: LoadCostInput): LoadCost | null {
  const { stepMs, roundMs, encumbrance, encumbranceMax, legSteps } = input;
  if (stepMs === null || roundMs === null || roundMs <= 0) return null;
  const said = { stepMs, roundMs, legs: legSteps.length };
  if (encumbrance === null || encumbranceMax === null || encumbranceMax <= 0) {
    return { ...said, loadMs: null, lighter: null };
  }
  // What the wire adds to the formula for this character: latency, less its Quickness.
  const offsetMs = stepMs - formulaMs(encumbrance, encumbranceMax);
  if (Math.abs(offsetMs) > FIT_MS) return { ...said, loadMs: null, lighter: null };
  const loadMs = formulaMs(encumbrance, encumbranceMax) - formulaMs(0, encumbranceMax);

  // The cheapest leg to bring inside a round fewer says how much to shed.
  let target: number | null = null;
  for (const steps of legSteps) {
    const rounds = legRounds(steps, stepMs, roundMs);
    if (rounds < 2 || steps < 1) continue;
    const needed = ((rounds - 1) * roundMs - ARRIVAL_MS) / steps;
    const weight = weightForStep(needed, offsetMs, encumbranceMax);
    if (weight !== null && weight < encumbrance) target = Math.max(target ?? 0, weight);
  }
  if (target === null) return { ...said, loadMs, lighter: null };

  const lighterStepMs = formulaMs(target, encumbranceMax) + offsetMs;
  const legs = legSteps.filter(
    (steps) => legRounds(steps, lighterStepMs, roundMs) < legRounds(steps, stepMs, roundMs)
  ).length;
  const weight = encumbrance - target;
  const carried = coinWeight(input.coins);
  const changed = coinWeightChanged(input.coins);
  const shed = carried === null || changed === null ? 0 : carried - changed;
  return {
    ...said,
    loadMs,
    lighter: { weight, legs, coins: shed > 0 ? { weight: shed, enough: shed >= weight } : null }
  };
}
