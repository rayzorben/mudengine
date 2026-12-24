/**
 * What a typed palette query reaches past the commands, asked as it changes.
 *
 * Debounced and floored at the figures the route panel's field uses, since
 * both search the same rooms. A search that failed leaves no rows standing:
 * Enter on the last query's room would walk the character there.
 */
import { useEffect, useState } from 'react';

import type { Found } from '../lib/paletteCommand';
import { tuning } from '../lib/tuning';
import { errorMessage } from '@shared/values';

export interface PaletteSearch {
  found: Found[];
  /** Why the world database could not be searched for this query, or null. */
  failed: string | null;
  /** Whether `found` is this query's answer rather than one still being asked for. */
  settled: boolean;
}

export function usePaletteSearch(
  open: boolean,
  query: string,
  find: ((query: string) => Promise<Found[]>) | undefined
): PaletteSearch {
  const [found, setFound] = useState<Found[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  /** The query last answered, or failed. */
  const [answered, setAnswered] = useState('');
  const needle = query.trim();

  useEffect(() => {
    if (!open || find === undefined) return;
    setFailed(null);
    const answer = (blocks: Found[], reason: string | null): void => {
      setFound(blocks);
      setFailed(reason);
      setAnswered(needle);
    };
    if (needle.length < tuning().roomSearchMinChars) {
      answer([], null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      find(needle).then(
        (blocks) => {
          if (live)
            answer(
              blocks.filter((block) => block.items.length > 0),
              null
            );
        },
        // Shown as failed, so it does not read as no rooms, monsters or items by that name.
        (error: unknown) => {
          if (live) answer([], errorMessage(error));
        }
      );
    }, tuning().roomSearchDebounceMs);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [open, find, needle]);

  return { found, failed, settled: find === undefined || answered === needle };
}
