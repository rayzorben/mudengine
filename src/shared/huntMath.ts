/**
 * Arithmetic the hunting simulator shares. MMUD Explorer is written in Visual
 * Basic, so its formulas round the way VB does; the figures only match when
 * every rounding here is the one Explorer makes.
 */

/** VB's Fix: the whole part, towards zero. */
export const fix = Math.trunc;

/** VB Round: a half goes to the even neighbour. */
export function vbRound(x: number, d = 0): number {
  const m = Math.pow(10, d);
  const y = x * m;
  const f = Math.floor(y);
  const diff = y - f;
  let r: number;
  if (Math.abs(diff - 0.5) < 1e-9) r = f % 2 === 0 ? f : f + 1;
  else r = Math.round(y);
  return r / m;
}

/** VB integer division: operands rounded, quotient truncated. */
export const idiv = (a: number, b: number): number => fix(vbRound(a) / vbRound(b));

export const roundUpHalf = (x: number): number => -Math.floor(-(x * 2)) / 2;

/** VB has no Ceiling; Explorer builds it from Fix. */
export const ceilFix = (v: number): number => (v === fix(v) ? v : v > 0 ? fix(v) + 1 : fix(v));

export function normCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d =
    0.3989422804 *
    Math.exp((-z * z) / 2) *
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - d : d;
}

function sat(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

export function smoothStep(e0: number, e1: number, x: number): number {
  if (e0 === e1) return x >= e1 ? 1 : 0;
  const t = sat((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** GreaterMUD's diminishing returns: what is past a cap counts by its triangular root. */
export function gmudDiminishing(v: number, scale: number): number {
  const neg = v < 0;
  if (neg) v = -v;
  const tri = (Math.sqrt(8 * (v / scale) + 1) - 1) / 2;
  return (neg ? -tri : tri) * scale;
}

/**
 * The simulator's random stream is the client's one seeded generator. A
 * monster's rounds are seeded by its number, so two gear sets face the same
 * rolls and differ only by what they wear.
 */
export { mulberry32, type Random as HuntRandom } from './dice';

/** A number from text (FNV-1a): a seed for the fights keyed by a lair's id, and a print of a room. */
export function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Runs steps to their end in one go, for a caller with nobody to hand the thread back to. */
export function finish<T>(steps: Generator<unknown, T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
