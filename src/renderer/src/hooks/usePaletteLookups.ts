/**
 * The lookups chosen in the palette (user, 2026-12-01). Nothing on screen
 * printed the name, so the first opens in the middle of the window, and each
 * one after opens beside those already up so two monsters can be read against
 * each other. They are outside the one-at-a-time slot (`useSlideOuts`): a
 * clicked name's panel neither puts them away nor is put away by them.
 * `PaletteLookup` draws each. See `mudengine-ui` › `parts/tables.md`.
 */
import { useCallback, useRef, useState } from 'react';

import type { Asked } from '../components/ReferencePopover';
import { lookupRow } from '../lib/popover';
import type { ReferredTable } from '@shared/abilities';

/** One lookup. `id` is its place in the row, kept while its name changes. */
export interface LookedUp {
  id: number;
  asked: Asked;
}

export interface PaletteLookups {
  /** Oldest first, standing side by side. */
  lookups: readonly LookedUp[];
  /** A name chosen in the palette. */
  lookUp(name: string): void;
  /** A name clicked inside a lookup, which takes that lookup's place. See `Asked.table`. */
  lookUpIn(id: number, name: string, table?: ReferredTable): void;
  dismissLookup(id: number): void;
}

export function usePaletteLookups(): PaletteLookups {
  const [lookups, setLookups] = useState<readonly LookedUp[]>([]);
  const next = useRef(0);
  const lookUp = useCallback((name: string) => {
    // The row is measured here, on the choice, before the new panel is drawn.
    const anchor = lookupRow() ?? 'centre';
    const id = next.current++;
    setLookups((open) => [...open, { id, asked: { name, anchor } }]);
  }, []);
  const lookUpIn = useCallback((id: number, name: string, table?: ReferredTable) => {
    setLookups((open) =>
      open.map((at) =>
        at.id === id ? { id, asked: { name, table, anchor: at.asked.anchor } } : at
      )
    );
  }, []);
  const dismissLookup = useCallback((id: number) => {
    setLookups((open) => open.filter((at) => at.id !== id));
  }, []);
  return { lookups, lookUp, lookUpIn, dismissLookup };
}
