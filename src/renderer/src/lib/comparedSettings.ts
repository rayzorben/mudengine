/**
 * The settings Compare Recommended Settings is showing, while its dialog is
 * open. The dialog draws each one the way the character's settings page does,
 * so that page has to be drawn whole behind it: `useSettingsFind` reads this
 * and narrows the form to these settings, as it does for a decision's, and
 * the dialog reads the labels off the form (`lib/sanePlaces.ts`).
 */
import { useSyncExternalStore } from 'react';

let compared: readonly string[] | null = null;
const listeners = new Set<() => void>();

/** The settings being compared, as fields name them (`automation.health.restBelow`), or null to stop. */
export function compareSettings(settings: readonly string[] | null): void {
  compared = settings;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The settings being compared; null while the dialog is closed. */
export function useComparedSettings(): readonly string[] | null {
  return useSyncExternalStore(subscribe, () => compared);
}
