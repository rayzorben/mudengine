/**
 * The Left Behind face's last removal: what the foot offers to undo, or why it
 * could not be done. Held by the card and not the face, so the face stays
 * offered while its last block is taken off or on its way back.
 */
import { useCallback, useRef, useState } from 'react';

import { errorMessage } from '@shared/values';
import type { LeftBehindActions } from '../lib/leftBehind';

export type LastRemoval =
  | { kind: 'removed'; key: string; item: string | null; what: string }
  /** Asked back: the foot is gone, and the face waits for the list that has it. */
  | { kind: 'undone' }
  | { kind: 'failed'; why: string };

export interface LeftBehindDesk {
  last: LastRemoval | null;
  /** `item` off the block `key`, or the whole block at null; `what` is what the foot calls it. */
  remove(key: string, item: string | null, what: string): void;
  undo(key: string, item: string | null): void;
  /** The foot put away: the face went off screen. */
  settle(): void;
}

export function useLeftBehind(actions: LeftBehindActions | undefined): LeftBehindDesk | null {
  const [last, setLast] = useState<LastRemoval | null>(null);
  /** The latest ask: an answer to an older one says nothing about what the foot shows now. */
  const latest = useRef(0);

  // Shown before the answer: the list can arrive first, empty, and the face would go with it.
  const show = useCallback((next: LastRemoval | null, asked?: Promise<string | null>): void => {
    const ask = (latest.current += 1);
    setLast(next);
    const failed = (why: string): void => {
      if (latest.current === ask) setLast({ kind: 'failed', why });
    };
    void asked?.then(
      (why) => {
        if (why !== null) failed(why);
      },
      (error: unknown) => failed(errorMessage(error))
    );
  }, []);

  const remove = useCallback(
    (key: string, item: string | null, what: string): void =>
      show({ kind: 'removed', key, item, what }, actions?.remove(key, item)),
    [actions, show]
  );
  const undo = useCallback(
    (key: string, item: string | null): void => show({ kind: 'undone' }, actions?.undo(key, item)),
    [actions, show]
  );
  const settle = useCallback(() => show(null), [show]);

  return actions === undefined ? null : { last, remove, undo, settle };
}
