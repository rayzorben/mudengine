/**
 * The enlarged card, read by the chrome that draws it and by the window's
 * Escape. The store is `lib/cardEnlarge.ts`.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';

import type { Hotkey } from './useHotkeys';
import { enlargedCard, reduceCard, watchEnlarged, type EnlargedCard } from '../lib/cardEnlarge';
import type { SessionId } from '@shared/ipc';

const NO_KEYS: Hotkey[] = [];
const ESCAPE: Hotkey[] = [{ key: 'Escape', run: () => reduceCard() }];

export function useEnlargedCard(): EnlargedCard | null {
  return useSyncExternalStore(watchEnlarged, enlargedCard);
}

/** Escape puts the enlarged card back, bound only while a card is enlarged. */
export function useEnlargedKeys(): Hotkey[] {
  return useEnlargedCard() ? ESCAPE : NO_KEYS;
}

/**
 * The enlarged card is put back when the shown character changes. A card is
 * keyed by its id, so it stays mounted across the change and is drawn as the
 * next character's, while Escape would stay bound to the last one's.
 */
export function useReducedOnSwitch(shown: SessionId): void {
  useEffect(() => () => reduceCard(), [shown]);
}

/**
 * A card that leaves the screen while enlarged is put back: one put away or
 * hidden with its group. Otherwise Escape stays bound to a card nobody can
 * see.
 */
export function useReducedOnLeave(enlarged: boolean, onEnlarge?: (next: boolean) => void): void {
  const latest = useRef({ enlarged, onEnlarge });
  latest.current = { enlarged, onEnlarge };
  useEffect(
    () => () => {
      if (latest.current.enlarged) latest.current.onEnlarge?.(false);
    },
    []
  );
}
