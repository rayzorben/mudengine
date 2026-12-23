/**
 * The settings screen's find field: what is typed, and which sections of the
 * form on screen answer it. `mudengine-settings` › *Find a setting*. While
 * Compare Recommended Settings is open, the form is narrowed the same way to
 * the settings it compares.
 */
import { useLayoutEffect, useState, type RefObject } from 'react';

import { useComparedSettings } from '../lib/comparedSettings';
import {
  applyFieldSet,
  applySettingsSearch,
  clearSettingsSearch,
  searches
} from '../lib/settingsSearch';

export interface SettingsFind {
  query: string;
  setQuery(query: string): void;
  /** The query has words or the compare dialog is open, so the forms draw every section. */
  searching: boolean;
  /** The sections shown, in the order drawn; null while not searching. */
  found: readonly string[] | null;
}

/**
 * @param body The screen's body, which holds whichever form is on screen. It
 *   is watched rather than the form, because a page or character switch
 *   replaces the form, and a switch opened under a search draws new fields.
 * @param open The screen is on screen. It stays mounted while closed, so the
 *   words typed are dropped here when it closes.
 */
export function useSettingsFind(body: RefObject<HTMLElement>, open: boolean): SettingsFind {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly string[] | null>(null);
  // The words belong to one visit: the next character opened shows its whole form.
  const [shown, setShown] = useState(open);
  if (shown !== open) {
    setShown(open);
    if (!open) setQuery('');
  }
  // Compare Recommended Settings reads the whole form while its dialog is open (`lib/sanePlaces.ts`).
  const fields = useComparedSettings();
  const searching = searches(query) || fields !== null;

  useLayoutEffect(() => {
    const root = body.current;
    if (!searching || root === null) {
      setFound(null);
      return;
    }
    const run = (): void => {
      const form = root.querySelector('.settings-form');
      const next =
        form === null
          ? []
          : fields === null
            ? applySettingsSearch(form, query)
            : applyFieldSet(form, fields);
      setFound((was) => (was !== null && was.join() === next.join() ? was : next));
    };
    run();
    if (fields === null) root.querySelector('.settings-form')?.scrollTo({ top: 0 });
    // The marks are attributes, so writing them never wakes this again; the
    // rail and the saving row change without changing what the form holds.
    const watch = new MutationObserver((records) => {
      if (records.some((record) => !outsideTheForm(record.target))) run();
    });
    watch.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      watch.disconnect();
      clearSettingsSearch(root);
    };
  }, [body, query, searching, fields]);

  return { query, setQuery, searching, found };
}

function outsideTheForm(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return (element?.closest('.settings-nav, .settings-actions') ?? null) !== null;
}
