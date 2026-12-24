/**
 * The portals a way goes around (`Route.portalsShut`), carried on it so every
 * walk made for it goes around them too: every vortex and Negative Power Plane
 * portal, or, where the way gone around took neither, its own phrases
 * (`portalsShutBy`). Beneath `world.ts` and `portals.ts`, which both read it.
 */
import { isRecord } from './values';

export type PortalsShut = { kind: 'vortex' } | { kind: 'phrases'; phrases: string[] };

/** Whether a value off a press is one (`asRoute`). */
export function isPortalsShut(value: unknown): value is PortalsShut {
  if (!isRecord(value)) return false;
  const { kind, phrases } = value;
  if (kind === 'vortex') return true;
  return (
    kind === 'phrases' &&
    Array.isArray(phrases) &&
    phrases.every((phrase) => typeof phrase === 'string')
  );
}
