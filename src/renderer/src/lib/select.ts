/**
 * What the client's dropdown lists (`components/Select.tsx`): declared here so
 * a table in `lib/` can say how its choices are drawn without importing the
 * component.
 */
import type { ReactNode } from 'react';

/** What a choice does, as its mark is tinted: leaves or stops, waits, is safe, acts, or none. */
export type SelectTone = 'bad' | 'warn' | 'ok' | 'accent' | 'quiet';

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  /** What choosing it does, beside its name in the list and in the control. */
  hint?: string;
  /** A glyph in a tinted square before the name. */
  mark?: ReactNode;
  tone?: SelectTone;
  /** The heading it is listed under; options of one group are given together. */
  group?: string;
  disabled?: boolean;
}

/** The attribute a `listed` dropdown states its choices in while shut. */
export const SELECT_LISTED = 'data-options';

/**
 * The choices a `listed` dropdown's control states, as value and words; none
 * for a control that states none or whose attribute does not read.
 */
export function listedChoices(control: Element | null): Array<readonly [string, string]> {
  const stated = control?.getAttribute(SELECT_LISTED) ?? null;
  if (stated === null) return [];
  try {
    const pairs: unknown = JSON.parse(stated);
    if (!Array.isArray(pairs)) return [];
    return pairs.flatMap((pair) =>
      Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string'
        ? [[pair[0], pair[1].trim()] as const]
        : []
    );
  } catch {
    // An attribute this client did not write names no choices.
    return [];
  }
}
