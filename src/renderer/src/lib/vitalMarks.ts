/**
 * Run and Rest as one character's file states them, for the marks on its
 * health: `ProfileSummary.runBelow` and `restBelow`, or null for both until
 * the file arrives.
 */
import type { ProfileSummary } from '@shared/ipc';

export type VitalMarks = { [K in 'runBelow' | 'restBelow']: ProfileSummary[K] | null };

/** A character whose file has not arrived: no marks until it does. */
export const UNKNOWN_MARKS: VitalMarks = { runBelow: null, restBelow: null };
